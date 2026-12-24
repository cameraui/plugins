package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	sdk "github.com/cameraui/sdk/go"

	"github.com/shareed2k/reolinkproxy/pkg/baichuan"
	"github.com/shareed2k/reolinkproxy/pkg/bridge"
)

const (
	discoveryPrefix    = "reolink:"
	defaultRTSPPort    = 8556
	defaultWebhookPort = 8557
	adoptProbeTimeout  = 45 * time.Second
	channelInfoTimeout = 10 * time.Second
	lensFluentWait     = 10 * time.Second
	nvrRefreshTimeout  = 15 * time.Second
	storageKeyNVRs     = "nvrs"
	storageKeyDuals    = "dualLensCameras"
	lensIDSuffix       = ":lens1"
	presenceGrace      = 5 * time.Minute
	discoverySettle    = 2 * time.Second
	discoveryRetryWait = 30 * time.Second
)

type ReolinkPlugin struct {
	sdk.BasePlugin

	mu              sync.Mutex
	bridge          *bridge.Bridge
	watcher         *baichuan.Watcher
	watchCancel     context.CancelFunc
	cameras         map[string]*reolinkCamera    // camera ID → controller
	existing        map[string]*sdk.CameraDevice // camera ID → device
	discovered      map[string]discoveredEntry   // discovery ID → device (+ NVR channel)
	lastSeen        map[string]time.Time         // discovery ID → last discovery reply
	nvrs            map[string]storedNVR         // base discovery ID → connected NVR
	duals           map[string]storedNVR         // base discovery ID → dual-lens camera, tele channels
	pendingSettings map[string]cameraSettings
	refreshingNVRs  atomic.Bool
}

type discoveredEntry struct {
	device  baichuan.DiscoveredDevice
	channel int
	manual  bool
	tele    bool
	// 1 for the second lens of a dual-lens camera on an NVR channel
	lens int
}

type storedNVR struct {
	Username string `json:"username"`
	Password string `json:"password"`
	IP       string `json:"ip,omitempty"`
	UID      string `json:"uid,omitempty"`
	Name     string `json:"name,omitempty"`
	Manual   bool   `json:"manual,omitempty"`
	Channels []int  `json:"channels"`
	// NVR channels whose camera has a second lens
	Lenses []int `json:"lenses,omitempty"`
}

type cameraSettings struct {
	Host               string
	UID                string
	Username           string
	Password           string
	Channel            int
	ChannelUID         string
	Lens               int
	Streams            []string
	BatteryCamera      bool
	HasSiren           bool
	HasSpotlight       bool
	HasTalk            bool
	HasPTZ             bool
	PTZPan             bool
	PTZTilt            bool
	PTZZoom            bool
	HasDoorbell        bool
	HasTamper          bool
	HasAI              bool
	MainsPowered       bool
	LiveCatchUpSeconds int
}

var _ sdk.DiscoveryProvider = (*ReolinkPlugin)(nil)
var _ sdk.StorageSchemaProvider = (*ReolinkPlugin)(nil)

func NewPlugin(logger *sdk.Logger, api *sdk.PluginAPI, storage *sdk.DeviceStorage) sdk.Plugin {
	p := &ReolinkPlugin{
		BasePlugin:      sdk.NewBasePlugin(logger, api, storage),
		cameras:         make(map[string]*reolinkCamera),
		existing:        make(map[string]*sdk.CameraDevice),
		discovered:      make(map[string]discoveredEntry),
		lastSeen:        make(map[string]time.Time),
		nvrs:            make(map[string]storedNVR),
		duals:           make(map[string]storedNVR),
		pendingSettings: make(map[string]cameraSettings),
	}

	api.On(string(sdk.APIEventFinishLaunching), func(...any) { p.start() })
	api.On(string(sdk.APIEventShutdown), func(...any) { p.stop() })

	return p
}

func (p *ReolinkPlugin) StorageSchema() []sdk.JsonSchema {
	storeTrue := true
	storeFalse := false
	return []sdk.JsonSchema{
		{
			Type:         sdk.JsonSchemaTypeNumber,
			Key:          "rtspPort",
			Title:        "Bridge RTSP Port",
			Description:  "Local port the embedded RTSP bridge listens on (loopback only). Restart the plugin after changing it.",
			DefaultValue: defaultRTSPPort,
			Minimum:      sdk.Float64(1024),
			Maximum:      sdk.Float64(65535),
			Store:        &storeTrue,
			Required:     true,
		},
		{
			Type:         sdk.JsonSchemaTypeNumber,
			Key:          "webhookPort",
			Title:        "Event Webhook Port",
			Description:  "Port battery cameras push their events to (must be reachable from the camera network). Restart the plugin after changing it.",
			DefaultValue: defaultWebhookPort,
			Minimum:      sdk.Float64(1024),
			Maximum:      sdk.Float64(65535),
			Store:        &storeTrue,
			Required:     true,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         "manualName",
			Title:       "Camera Name",
			Description: "Add a camera manually when LAN discovery cannot reach it (different subnet, or battery camera by UID).",
			Store:       &storeFalse,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         "manualHost",
			Title:       "IP Address",
			Description: "Camera IP for a direct connection (Baichuan TCP, port 9000).",
			Store:       &storeFalse,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         "manualUID",
			Title:       "UID",
			Description: "Reolink UID for local broadcast connection (same network segment only). Used when no IP is set.",
			Store:       &storeFalse,
		},
		{
			Type:        sdk.JsonSchemaTypeSubmit,
			Key:         "onAddManual",
			Title:       "Add Camera",
			Description: "Adds the camera to the discovered list; adopt it from there with its credentials.",
			OnClick:     p.onAddManual,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         "forgetNVRHost",
			Title:       "NVR IP / UID",
			Description: "Remove a connected NVR: deletes its stored credentials and channel entries from the discovered list. Already adopted channel cameras are not touched.",
			Store:       &storeFalse,
		},
		{
			Type:        sdk.JsonSchemaTypeSubmit,
			Key:         "onForgetNVR",
			Title:       "Forget NVR",
			Description: "Removes the NVR entered above.",
			OnClick:     p.onForgetNVR,
		},
		{
			Type:   sdk.JsonSchemaTypeString,
			Key:    storageKeyNVRs,
			Title:  "Connected NVRs",
			Hidden: true,
			Store:  &storeTrue,
		},
	}
}

func (p *ReolinkPlugin) onForgetNVR(value any) *sdk.FormSubmitResponse {
	values, _ := value.(map[string]any)
	target, _ := values["forgetNVRHost"].(string)
	target = strings.TrimSpace(target)
	if target == "" {
		return &sdk.FormSubmitResponse{Toast: &sdk.ToastMessage{Type: "error", Message: "Enter the NVR's IP or UID."}}
	}

	p.mu.Lock()
	baseID := ""
	for id, nvr := range p.nvrs {
		if nvr.IP == target || nvr.UID == target || strings.EqualFold(nvr.Name, target) {
			baseID = id
			break
		}
	}
	if baseID == "" {
		p.mu.Unlock()
		return &sdk.FormSubmitResponse{Toast: &sdk.ToastMessage{Type: "error", Message: "No connected NVR matches " + target + "."}}
	}

	delete(p.nvrs, baseID)
	p.persistNVRs()

	prefix := baseID + ":ch"
	removed := 0
	for id, e := range p.discovered {
		if e.channel >= 0 && strings.HasPrefix(id, prefix) {
			delete(p.discovered, id)
			removed++
		}
	}
	p.mu.Unlock()

	p.Logger.Log(fmt.Sprintf("Forgot NVR %s (%d channel entries removed)", target, removed))
	return &sdk.FormSubmitResponse{Toast: &sdk.ToastMessage{Type: "success", Message: fmt.Sprintf("NVR removed (%d channel entries). Adopted cameras are unaffected.", removed)}}
}

func (p *ReolinkPlugin) loadNVRs() {
	raw, _ := p.Storage.GetValue(storageKeyNVRs).(string)
	if raw == "" {
		return
	}

	var nvrs map[string]storedNVR
	if err := json.Unmarshal([]byte(raw), &nvrs); err != nil {
		p.Logger.Warn("Failed to parse stored NVRs:", err)
		return
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	p.nvrs = nvrs
	for baseID, nvr := range nvrs {
		device := nvr.device()
		for _, ch := range nvr.Channels {
			p.discovered[channelDiscoveryID(baseID, ch)] = discoveredEntry{device: device, channel: ch, manual: nvr.Manual}
		}
		for _, ch := range nvr.Lenses {
			p.discovered[channelDiscoveryID(baseID, ch)+lensIDSuffix] = discoveredEntry{device: device, channel: ch, manual: nvr.Manual, lens: 1}
		}
	}
}

func (p *ReolinkPlugin) persistNVRs() {
	raw, err := json.Marshal(p.nvrs)
	if err != nil {
		return
	}
	if err := p.Storage.SetValue(storageKeyNVRs, string(raw)); err != nil {
		p.Logger.Warn("Failed to persist NVRs:", err)
	}
}

func (p *ReolinkPlugin) loadDuals() {
	raw, _ := p.Storage.GetValue(storageKeyDuals).(string)
	if raw == "" {
		return
	}

	var duals map[string]storedNVR
	if err := json.Unmarshal([]byte(raw), &duals); err != nil {
		p.Logger.Warn("Failed to parse stored dual-lens cameras:", err)
		return
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	p.duals = duals
	for baseID, dual := range duals {
		device := dual.device()
		for _, ch := range dual.Channels {
			p.discovered[channelDiscoveryID(baseID, ch)] = discoveredEntry{device: device, channel: ch, manual: dual.Manual, tele: true}
		}
	}
}

func (p *ReolinkPlugin) persistDuals() {
	raw, err := json.Marshal(p.duals)
	if err != nil {
		return
	}
	if err := p.Storage.SetValue(storageKeyDuals, string(raw)); err != nil {
		p.Logger.Warn("Failed to persist dual-lens cameras:", err)
	}
}

func (p *ReolinkPlugin) start() {
	p.loadNVRs()
	p.loadDuals()

	port := defaultRTSPPort
	if v, ok := toInt(p.Storage.GetValue("rtspPort", defaultRTSPPort)); ok && v > 0 {
		port = v
	}

	webhookPort := defaultWebhookPort
	if v, ok := toInt(p.Storage.GetValue("webhookPort", defaultWebhookPort)); ok && v > 0 {
		webhookPort = v
	}

	b := bridge.New(bridge.Options{
		RTSPAddress:    fmt.Sprintf("127.0.0.1:%d", port),
		WebhookAddress: fmt.Sprintf(":%d", webhookPort),
		Logger:         bridgeLogger{p.Logger},
	})
	if err := b.Start(); err != nil {
		p.Logger.Error("Failed to start RTSP bridge:", err)
		return
	}

	p.mu.Lock()
	p.bridge = b
	devices := make([]*sdk.CameraDevice, 0, len(p.existing))
	for _, dev := range p.existing {
		devices = append(devices, dev)
	}
	p.mu.Unlock()

	for _, dev := range devices {
		p.initializeCamera(dev)
	}

	p.startDiscoveryWatch()
}

func (p *ReolinkPlugin) stop() {
	p.mu.Lock()
	b := p.bridge
	cancel := p.watchCancel
	p.bridge = nil
	p.watcher = nil
	p.watchCancel = nil
	p.cameras = make(map[string]*reolinkCamera)
	p.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if b != nil {
		b.Close()
	}
}

func (p *ReolinkPlugin) startDiscoveryWatch() {
	ctx, cancel := context.WithCancel(context.Background())
	watcher := baichuan.NewWatcher(p.recordDiscovered)

	p.mu.Lock()
	p.watcher = watcher
	p.watchCancel = cancel
	p.mu.Unlock()

	go func() {
		for ctx.Err() == nil {
			if err := watcher.Run(ctx); err != nil && ctx.Err() == nil {
				p.Logger.Warn("Reolink discovery watcher stopped:", err)
				select {
				case <-ctx.Done():
				case <-time.After(discoveryRetryWait):
				}
			}
		}
	}()
}

func (p *ReolinkPlugin) recordDiscovered(device baichuan.DiscoveredDevice) {
	id := discoveryID(device)

	p.mu.Lock()
	defer p.mu.Unlock()

	p.lastSeen[id] = time.Now()
	if existing, ok := p.discovered[id]; ok {
		p.discovered[id] = discoveredEntry{device: device, channel: existing.channel, manual: existing.manual}
		return
	}
	p.discovered[id] = discoveredEntry{device: device, channel: -1}
}

func (p *ReolinkPlugin) ConfigureCameras(cameras []*sdk.CameraDevice) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, dev := range cameras {
		p.existing[dev.ID()] = dev
	}
	return nil
}

func (p *ReolinkPlugin) OnCameraAdded(dev *sdk.CameraDevice) error {
	p.mu.Lock()
	p.existing[dev.ID()] = dev
	settings, hasPending := p.pendingSettings[dev.NativeID()]
	if hasPending {
		delete(p.pendingSettings, dev.NativeID())
	}
	ready := p.bridge != nil
	p.mu.Unlock()

	if hasPending {
		if err := persistSettings(dev.Storage(), settings); err != nil {
			p.Logger.Error("Failed to persist settings for", dev.Name(), ":", err)
			return err
		}
	}
	if ready {
		p.initializeCamera(dev)
	}
	return nil
}

func (p *ReolinkPlugin) OnCameraReleased(cameraID string) error {
	p.mu.Lock()
	dev := p.existing[cameraID]
	delete(p.existing, cameraID)
	cam := p.cameras[cameraID]
	delete(p.cameras, cameraID)
	b := p.bridge
	p.mu.Unlock()

	if cam != nil && b != nil {
		cam.release(b)
	}

	// offer the released camera for re-adoption without waiting for a rescan
	if dev != nil && dev.NativeID() != "" {
		p.mu.Lock()
		entry, ok := p.discovered[dev.NativeID()]
		p.mu.Unlock()
		if ok {
			_ = p.API.DeviceManager.PushDiscoveredCameras([]sdk.DiscoveredCamera{discoveredCameraFrom(dev.NativeID(), entry)})
		}
	}
	return nil
}

func (p *ReolinkPlugin) OnDiscoverCameras() ([]sdk.DiscoveredCamera, error) {
	p.refreshNVRs()

	p.mu.Lock()
	watcher := p.watcher
	p.mu.Unlock()

	if watcher != nil {
		watcher.Ping()
		time.Sleep(discoverySettle)
	}

	now := time.Now()

	p.mu.Lock()
	adopted := p.adoptedIDsLocked()

	out := make([]sdk.DiscoveredCamera, 0, len(p.discovered))
	for id, entry := range p.discovered {
		if _, ok := adopted[id]; ok {
			continue
		}
		if entry.tele {
			if _, ok := adopted[baseDiscoveryID(id)]; !ok {
				continue
			}
		}
		if entry.lens > 0 {
			if _, ok := adopted[strings.TrimSuffix(id, lensIDSuffix)]; !ok {
				continue
			}
		}
		if !entry.manual {
			presenceID := id
			if entry.channel >= 0 {
				presenceID = baseDiscoveryID(id)
			}
			if seenAt, ok := p.lastSeen[presenceID]; !ok || now.Sub(seenAt) > presenceGrace {
				continue
			}
		}
		out = append(out, discoveredCameraFrom(id, entry))
	}
	p.mu.Unlock()
	return out, nil
}

func (p *ReolinkPlugin) OnGetCameraSettings(camera sdk.DiscoveredCamera) ([]sdk.JsonSchema, error) {
	username := "admin"
	password := ""

	p.mu.Lock()
	if entry, ok := p.discovered[camera.ID]; ok && entry.channel >= 0 {
		baseID := baseDiscoveryID(camera.ID)
		if nvr, ok := p.nvrs[baseID]; ok {
			username = nvr.Username
			password = nvr.Password
		} else if dual, ok := p.duals[baseID]; ok {
			username = dual.Username
			password = dual.Password
		}
	}
	p.mu.Unlock()

	return []sdk.JsonSchema{
		{
			Type:         sdk.JsonSchemaTypeString,
			Key:          "username",
			Title:        "Username",
			Description:  "Username of the camera's local account.",
			DefaultValue: username,
			Required:     true,
		},
		{
			Type:         sdk.JsonSchemaTypeString,
			Key:          "password",
			Title:        "Password",
			Description:  "Password of the camera's local account (set in the Reolink app).",
			Format:       sdk.StringFormatPassword,
			DefaultValue: password,
			Required:     true,
		},
	}, nil
}

func baseDiscoveryID(id string) string {
	if idx := strings.LastIndex(id, ":ch"); idx >= 0 {
		return id[:idx]
	}
	return id
}

func (p *ReolinkPlugin) OnAdoptCamera(camera sdk.DiscoveredCamera, settings map[string]any) (map[string]any, error) {
	p.mu.Lock()
	entry, ok := p.discovered[camera.ID]
	p.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("unknown discovered camera %q", camera.ID)
	}
	device := entry.device

	username, _ := settings["username"].(string)
	password, _ := settings["password"].(string)
	if username == "" || password == "" {
		return nil, fmt.Errorf("username and password are required")
	}

	channel := max(entry.channel, 0)

	ctx, cancel := context.WithTimeout(context.Background(), adoptProbeTimeout)
	defer cancel()

	probe, err := probeCamera(ctx, device, username, password, uint8(channel), entry.lens) //#nosec G115
	if err != nil {
		return nil, fmt.Errorf("failed to connect to %s: %w", camera.Name, err)
	}

	if entry.channel < 0 && probe.loginInfo.IsNVR() {
		return nil, p.expandNVR(camera, entry, username, password, probe.channels, probe.lenses)
	}

	caps := probe.caps
	if entry.lens > 0 {
		lensCaps, ok := caps.SubChannel(entry.lens)
		if !ok {
			return nil, fmt.Errorf("%s no longer reports a second lens", camera.Name)
		}
		// siren, light and speaker belong to the channel's own camera
		caps = baichuan.ChannelCapabilities{Battery: caps.Battery, PTZ: lensCaps.PTZ, Pan: lensCaps.Pan, Tilt: lensCaps.Tilt, Zoom: lensCaps.Zoom, Motion: lensCaps.Motion, AITypes: lensCaps.AITypes}
		probe.streams = []string{"main"}
		if probe.lensFluent {
			probe.streams = append(probe.streams, "sub")
		} else {
			p.Logger.Log(fmt.Sprintf("%s: the recorder sends no Fluent stream for the second lens, the camera gets the Clear stream only", camera.Name))
		}
	} else if _, ok := caps.SubChannel(1); ok {
		// a dual-lens camera sends its second lens in the extern slot, so the channel has no balanced stream
		probe.streams = slices.DeleteFunc(probe.streams, func(stream string) bool { return stream == "extern" })
	}

	uid := device.UID
	if uid == "" {
		uid = probe.uid
	}
	camSettings := cameraSettings{
		Host:          device.IP,
		UID:           uid,
		Username:      username,
		Password:      password,
		Channel:       channel,
		ChannelUID:    connectedUID(probe.channelInfos, channel),
		Lens:          entry.lens,
		Streams:       probe.streams,
		BatteryCamera: caps.Battery,
		HasSiren:      caps.Siren,
		HasSpotlight:  caps.Floodlight,
		HasTalk:       caps.Talk,
		HasPTZ:        caps.PTZ,
		PTZPan:        caps.Pan,
		PTZTilt:       caps.Tilt,
		PTZZoom:       caps.Zoom,
		HasDoorbell:   caps.Doorbell,
		HasTamper:     caps.Tamper,
		HasAI:         len(caps.AITypes) > 0,

		LiveCatchUpSeconds: defaultLiveCatchUpSeconds,
	}
	p.Logger.Log(fmt.Sprintf("Detected capabilities for %s: streams=%v battery=%t siren=%t spotlight=%t talk=%t ptz=%t doorbell=%t chime=%t tamper=%t ai=%v",
		camera.Name, probe.streams, caps.Battery, caps.Siren, caps.Floodlight, caps.Talk, caps.PTZ, caps.Doorbell, caps.Chime, caps.Tamper, caps.AITypes))

	p.mu.Lock()
	p.pendingSettings[camera.ID] = camSettings
	p.mu.Unlock()

	name := camera.Name
	if name == "" {
		name = "Reolink " + device.IP
	}

	keepConnected := !caps.Battery

	sources := make([]map[string]any, 0, len(probe.streams))
	for _, profile := range probe.streams {
		sources = append(sources, map[string]any{
			"name":           profile,
			"role":           roleForProfile(profile),
			"useForSnapshot": false,
			"hotMode":        keepConnected && (profile == "main" || profile == "sub"),
			"preload":        true,
		})
	}

	info := map[string]any{
		"manufacturer": "Reolink",
	}
	if probe.info != nil {
		if probe.info.Type != "" {
			info["model"] = probe.info.Type
		}
		if probe.info.SerialNumber != "" {
			info["serialNumber"] = probe.info.SerialNumber
		}
		if probe.info.FirmwareVersion != "" {
			info["firmwareVersion"] = probe.info.FirmwareVersion
		}
	}
	if caps.Battery {
		info["power"] = "battery"
	}

	if entry.channel < 0 && probe.loginInfo.IsDualLens() {
		p.registerTeleLenses(camera.ID, entry, username, password, probe.loginInfo.ChannelNum)
	}
	if entry.channel >= 0 && entry.lens == 0 && slices.Contains(probe.lenses, entry.channel) {
		p.registerRecorderLens(camera.ID, entry)
	}

	p.Logger.Log("Adopted camera:", name)

	config := map[string]any{
		"name":     name,
		"nativeId": camera.ID,
		"info":     info,
		"sources":  sources,
	}
	if caps.Doorbell {
		config["type"] = "doorbell"
	}
	return config, nil
}

func (p *ReolinkPlugin) expandNVR(camera sdk.DiscoveredCamera, nvrEntry discoveredEntry, username string, password string, channels []int, lenses []int) error {
	if len(channels) == 0 {
		return fmt.Errorf("NVR %s reports no connected cameras", camera.Name)
	}
	device := nvrEntry.device

	p.mu.Lock()
	entries := p.storeNVRLocked(camera.ID, storedNVR{
		Username: username,
		Password: password,
		IP:       device.IP,
		UID:      device.UID,
		Name:     device.Name,
		Manual:   nvrEntry.manual,
		Channels: channels,
		Lenses:   lenses,
	})
	p.mu.Unlock()

	if len(entries) > 0 {
		if err := p.API.DeviceManager.PushDiscoveredCameras(entries); err != nil {
			return fmt.Errorf("push NVR channels: %w", err)
		}
	}

	p.Logger.Log(fmt.Sprintf("NVR %s expanded into %d channel camera(s)", camera.Name, len(entries)))
	return fmt.Errorf("NVR detected: %d channel camera(s) were added to the discovered list, adopt each channel individually (credentials are prefilled)", len(entries))
}

func (p *ReolinkPlugin) storeNVRLocked(baseID string, nvr storedNVR) []sdk.DiscoveredCamera {
	p.nvrs[baseID] = nvr
	p.persistNVRs()

	adopted := p.adoptedIDsLocked()

	device := nvr.device()
	entries := make([]sdk.DiscoveredCamera, 0, len(nvr.Channels))
	valid := make(map[string]struct{}, len(nvr.Channels))
	for _, ch := range nvr.Channels {
		chID := channelDiscoveryID(baseID, ch)
		valid[chID] = struct{}{}
		chEntry := discoveredEntry{device: device, channel: ch, manual: nvr.Manual}
		p.discovered[chID] = chEntry
		if slices.Contains(nvr.Lenses, ch) {
			valid[chID+lensIDSuffix] = struct{}{}
			p.discovered[chID+lensIDSuffix] = discoveredEntry{device: device, channel: ch, manual: nvr.Manual, lens: 1}
		}
		if _, ok := adopted[chID]; ok {
			continue
		}
		entries = append(entries, discoveredCameraFrom(chID, chEntry))
	}

	prefix := baseID + ":ch"
	for id, e := range p.discovered {
		if e.channel >= 0 && strings.HasPrefix(id, prefix) {
			if _, ok := valid[id]; !ok {
				delete(p.discovered, id)
			}
		}
	}
	return entries
}

func (p *ReolinkPlugin) refreshNVRs() {
	if !p.refreshingNVRs.CompareAndSwap(false, true) {
		return
	}
	p.mu.Lock()
	nvrs := maps.Clone(p.nvrs)
	p.mu.Unlock()

	// in the background, an NVR that is offline must not hold up the scan
	go func() {
		defer p.refreshingNVRs.Store(false)
		var wg sync.WaitGroup
		for baseID, nvr := range nvrs {
			wg.Go(func() { p.refreshNVR(baseID, nvr) })
		}
		wg.Wait()
	}()
}

func (p *ReolinkPlugin) refreshNVR(baseID string, nvr storedNVR) {
	ctx, cancel := context.WithTimeout(context.Background(), nvrRefreshTimeout)
	defer cancel()

	client, err := loginDevice(ctx, nvr.device(), nvr.Username, nvr.Password)
	if err != nil {
		p.Logger.Debug("Failed to reach NVR", nvr.Name, "for its cameras:", err)
		return
	}
	channels, err := client.OccupiedChannels(ctx)
	lenses := nvr.Lenses
	if support, supportErr := client.GetSupport(ctx); supportErr == nil {
		lenses = recorderLenses(support, client.LoginDeviceInfo())
	}
	_ = client.Close()
	// an empty list is more likely a hiccup than an NVR without cameras
	if err != nil || len(channels) == 0 || (slices.Equal(channels, nvr.Channels) && slices.Equal(lenses, nvr.Lenses)) {
		return
	}

	p.mu.Lock()
	current, ok := p.nvrs[baseID]
	if !ok {
		p.mu.Unlock()
		return
	}
	current.Channels = channels
	current.Lenses = lenses
	entries := p.storeNVRLocked(baseID, current)
	p.mu.Unlock()

	p.Logger.Log(fmt.Sprintf("NVR %s now reports %d camera(s), %d with a second lens", nvr.Name, len(channels), len(lenses)))
	if len(entries) > 0 {
		if err := p.API.DeviceManager.PushDiscoveredCameras(entries); err != nil {
			p.Logger.Warn("Failed to push NVR channels:", err)
		}
	}
}

func (p *ReolinkPlugin) registerTeleLenses(baseID string, baseEntry discoveredEntry, username string, password string, channelNum int) {
	channels := make([]int, 0, max(channelNum-1, 0))
	for ch := 1; ch < channelNum; ch++ {
		channels = append(channels, ch)
	}
	if len(channels) == 0 {
		return
	}
	device := baseEntry.device

	p.mu.Lock()
	p.duals[baseID] = storedNVR{
		Username: username,
		Password: password,
		IP:       device.IP,
		UID:      device.UID,
		Name:     device.Name,
		Manual:   baseEntry.manual,
		Channels: channels,
	}
	p.persistDuals()

	entries := make([]sdk.DiscoveredCamera, 0, len(channels))
	for _, ch := range channels {
		chID := channelDiscoveryID(baseID, ch)
		chEntry := discoveredEntry{device: device, channel: ch, manual: baseEntry.manual, tele: true}
		p.discovered[chID] = chEntry
		entries = append(entries, discoveredCameraFrom(chID, chEntry))
	}
	p.mu.Unlock()

	if err := p.API.DeviceManager.PushDiscoveredCameras(entries); err != nil {
		p.Logger.Warn("Failed to push tele lens camera:", err)
		return
	}
	p.Logger.Log(fmt.Sprintf("%s is a dual-lens camera, its tele lens was added to the discovered list", device.Name))
}

func (p *ReolinkPlugin) registerRecorderLens(channelID string, channelEntry discoveredEntry) {
	baseID := baseDiscoveryID(channelID)
	lensID := channelID + lensIDSuffix
	lensEntry := discoveredEntry{device: channelEntry.device, channel: channelEntry.channel, manual: channelEntry.manual, lens: 1}

	p.mu.Lock()
	nvr, ok := p.nvrs[baseID]
	if !ok {
		p.mu.Unlock()
		return
	}
	if !slices.Contains(nvr.Lenses, channelEntry.channel) {
		nvr.Lenses = append(nvr.Lenses, channelEntry.channel)
		p.nvrs[baseID] = nvr
		p.persistNVRs()
	}
	p.discovered[lensID] = lensEntry
	p.mu.Unlock()

	if err := p.API.DeviceManager.PushDiscoveredCameras([]sdk.DiscoveredCamera{discoveredCameraFrom(lensID, lensEntry)}); err != nil {
		p.Logger.Warn("Failed to push the second lens:", err)
		return
	}
	p.Logger.Log(fmt.Sprintf("The camera on CH%d has a second lens, it was added to the discovered list", channelEntry.channel+1))
}

func (p *ReolinkPlugin) adoptedIDsLocked() map[string]struct{} {
	adopted := make(map[string]struct{}, len(p.existing))
	for id, dev := range p.existing {
		nativeID := dev.NativeID()
		if nativeID == "" {
			continue
		}
		baseID := baseDiscoveryID(nativeID)
		_, onRecorder := p.nvrs[baseID]
		if cam, ok := p.cameras[id]; ok && onRecorder && baseID != nativeID {
			// a camera that followed its recorder channel counts by the channel it is on now
			channel, _ := cam.recorderPosition()
			nativeID = channelDiscoveryID(baseID, channel)
			if cam.settings.Lens > 0 {
				nativeID += lensIDSuffix
			}
		}
		adopted[nativeID] = struct{}{}
	}
	return adopted
}

type probeResult struct {
	info         *baichuan.DevInfo
	caps         baichuan.ChannelCapabilities
	streams      []string
	loginInfo    baichuan.LoginDeviceInfo
	channels     []int
	lenses       []int
	channelInfos []baichuan.ChannelInfo
	lensFluent   bool
	uid          string
}

func loginDevice(ctx context.Context, device baichuan.DiscoveredDevice, username string, password string) (*baichuan.Client, error) {
	client, err := baichuan.Dial(ctx, baichuan.Config{
		Host:     device.IP,
		Port:     9000,
		UID:      device.UID,
		Username: username,
		Password: password,
		Timeout:  10 * time.Second,
	})
	if err != nil {
		return nil, err
	}
	if err := client.Login(ctx); err != nil {
		_ = client.Close()
		return nil, err
	}
	return client, nil
}

func probeCamera(ctx context.Context, device baichuan.DiscoveredDevice, username string, password string, channel uint8, lens int) (probeResult, error) {
	client, err := loginDevice(ctx, device, username, password)
	if err != nil {
		return probeResult{}, err
	}
	defer func() { _ = client.Close() }()

	result := probeResult{
		streams:   []string{"main", "sub"},
		loginInfo: client.LoginDeviceInfo(),
		uid:       client.UID(),
	}

	if result.loginInfo.IsNVR() {
		if channels, err := client.OccupiedChannels(ctx); err == nil {
			result.channels = channels
		}
	}

	// msg 80 on an NVR describes the recorder, not the camera on this channel
	if result.loginInfo.IsNVR() {
		// the recorder doesn't answer for a sleeping or dead battery camera, the probe has to go on without it
		infoCtx, cancel := context.WithTimeout(ctx, channelInfoTimeout)
		result.info, _ = client.GetChannelDevInfo(infoCtx, channel)
		cancel()
	} else {
		result.info, _ = client.GetDevInfo(ctx)
	}

	support, err := client.GetSupport(ctx)
	if err != nil && (ctx.Err() != nil || client.Err() != nil) {
		// adopting without the report would store a battery camera as mains-powered, with no siren or PTZ
		return probeResult{}, fmt.Errorf("read the camera's capabilities: %w", err)
	}
	if err == nil {
		if caps, ok := support.CapabilitiesFor(channel); ok {
			result.caps = caps
		}
		result.lenses = recorderLenses(support, result.loginInfo)
	}
	if result.info != nil && strings.Contains(strings.ToLower(result.info.Type), "doorbell") {
		// some doorbell firmwares leave doorbellVersion out of the report
		result.caps.Doorbell = true
	}

	if profiles, err := client.StreamProfiles(ctx, channel); err == nil && len(profiles) > 0 {
		streams := make([]string, 0, len(profiles))
		for _, profile := range profiles {
			streams = append(streams, profile.Name)
		}
		result.streams = streams
	}

	// the recorder pushes its channel list right after the login, by now it has arrived
	result.channelInfos = client.ChannelInfos()

	// not every recorder serves the second lens's Fluent stream, so it has to show a picture once
	if lens > 0 {
		result.lensFluent = sendsVideo(ctx, client, channel, baichuan.StreamSecondLensFluent)
	}
	return result, nil
}

func sendsVideo(ctx context.Context, client *baichuan.Client, channel uint8, stream baichuan.Stream) bool {
	ctx, cancel := context.WithTimeout(ctx, lensFluentWait)
	defer cancel()

	reader, err := client.StartPreview(ctx, channel, stream)
	if err != nil {
		return false
	}
	defer reader.Close()

	for {
		select {
		case <-ctx.Done():
			return false
		case packet, ok := <-reader.Packets:
			if !ok {
				return false
			}
			if packet.Kind == baichuan.MediaPacketIFrame || packet.Kind == baichuan.MediaPacketPFrame {
				return true
			}
		}
	}
}

func (p *ReolinkPlugin) onAddManual(value any) *sdk.FormSubmitResponse {
	values, _ := value.(map[string]any)
	name, _ := values["manualName"].(string)
	host, _ := values["manualHost"].(string)
	uid, _ := values["manualUID"].(string)

	name = strings.TrimSpace(name)
	host = strings.TrimSpace(host)
	uid = strings.TrimSpace(uid)

	if host == "" && uid == "" {
		return &sdk.FormSubmitResponse{Toast: &sdk.ToastMessage{Type: "error", Message: "IP address or UID is required."}}
	}
	if name == "" {
		name = "Reolink " + host + uid
	}

	device := baichuan.DiscoveredDevice{IP: host, UID: uid, Name: name}
	id := discoveryID(device)
	entry := discoveredEntry{device: device, channel: -1, manual: true}

	p.mu.Lock()
	p.discovered[id] = entry
	p.mu.Unlock()

	if err := p.API.DeviceManager.PushDiscoveredCameras([]sdk.DiscoveredCamera{discoveredCameraFrom(id, entry)}); err != nil {
		p.Logger.Error("Failed to push manual camera:", err)
		return &sdk.FormSubmitResponse{Toast: &sdk.ToastMessage{Type: "error", Message: "Failed to add camera."}}
	}

	return &sdk.FormSubmitResponse{Toast: &sdk.ToastMessage{Type: "success", Message: name + " added. Adopt it from the discovered cameras list."}}
}

func (n storedNVR) device() baichuan.DiscoveredDevice {
	return baichuan.DiscoveredDevice{IP: n.IP, UID: n.UID, Name: n.Name}
}

func channelDiscoveryID(baseID string, channel int) string {
	return fmt.Sprintf("%s:ch%d", baseID, channel)
}

func recorderLenses(support *baichuan.Support, info baichuan.LoginDeviceInfo) []int {
	// a Home Hub answered the request for the second lens with another camera's picture
	if !info.IsNVR() || info.IsHub() {
		return nil
	}
	var lenses []int
	for i := range support.Channels {
		if _, ok := support.Channels[i].SubChannel(1); ok {
			lenses = append(lenses, support.Channels[i].Channel)
		}
	}
	return lenses
}

func connectedUID(infos []baichuan.ChannelInfo, channel int) string {
	for _, info := range infos {
		if info.Channel == channel && info.State == "connect" {
			return info.UID
		}
	}
	return ""
}

func discoveryID(device baichuan.DiscoveredDevice) string {
	switch {
	case device.MAC != "":
		return discoveryPrefix + strings.ToLower(device.MAC)
	case device.UID != "":
		return discoveryPrefix + device.UID
	default:
		return discoveryPrefix + device.IP
	}
}

func discoveredCameraFrom(id string, entry discoveredEntry) sdk.DiscoveredCamera {
	name := entry.device.Name
	if name == "" {
		name = "Reolink " + entry.device.IP
	}
	switch {
	case entry.tele:
		name += " Tele"
	case entry.lens > 0:
		name = fmt.Sprintf("%s CH%d Tele", name, entry.channel+1)
	case entry.channel >= 0:
		name = fmt.Sprintf("%s CH%d", name, entry.channel+1)
	}
	return sdk.DiscoveredCamera{
		ID:           id,
		Name:         name,
		Manufacturer: "Reolink",
		Address:      entry.device.IP,
	}
}

func roleForProfile(profile string) string {
	switch profile {
	case "sub":
		return "low-resolution"
	case "extern":
		return "mid-resolution"
	default:
		return "high-resolution"
	}
}

func truthy(value any, defaultValue bool) bool {
	if b, ok := value.(bool); ok {
		return b
	}
	return defaultValue
}

func toInt(value any) (int, bool) {
	switch v := value.(type) {
	case int:
		return v, true
	case int64:
		return int(v), true
	case float64:
		return int(v), true
	default:
		return 0, false
	}
}

type bridgeLogger struct {
	logger *sdk.Logger
}

func (l bridgeLogger) Debugf(format string, args ...any) {
	l.logger.Debug(fmt.Sprintf(format, args...))
}
func (l bridgeLogger) Infof(format string, args ...any) { l.logger.Log(fmt.Sprintf(format, args...)) }
func (l bridgeLogger) Warnf(format string, args ...any) { l.logger.Warn(fmt.Sprintf(format, args...)) }
func (l bridgeLogger) Errorf(format string, args ...any) {
	l.logger.Error(fmt.Sprintf(format, args...))
}

func main() {
	sdk.Run(NewPlugin)
}
