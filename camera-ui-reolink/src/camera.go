package main

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	sdk "github.com/cameraui/sdk/go"

	"github.com/shareed2k/reolinkproxy/pkg/baichuan"
	"github.com/shareed2k/reolinkproxy/pkg/bridge"
)

const (
	snapshotTimeout = 15 * time.Second
	// a sleeping camera woken over its UID takes about 20 s before it answers
	sleepingSnapshotTimeout = 40 * time.Second
	capabilitiesTimeout     = 15 * time.Second
)

type reolinkCamera struct {
	dev    *sdk.CameraDevice
	logger *sdk.Logger

	// Channel and ChannelUID change when the camera follows its recorder channel
	settingsMu sync.RWMutex
	settings   cameraSettings
	moving     atomic.Bool

	bridge       *bridge.Bridge
	mainsPowered atomic.Bool
	hasTalk      atomic.Bool
	capsOnce     sync.Once

	activeMu  sync.Mutex
	camMu     sync.RWMutex
	bridgeCam *bridge.Camera

	watchDisabled *sdk.Disposable

	motionSensor  *sdk.MotionSensor
	objectSensor  *sdk.ObjectSensor
	batterySensor *sdk.BatteryInfo
	spotlight     *reolinkSpotlight
	ptz           *reolinkPTZ

	doorbellOnce   sync.Once
	doorbellSensor *sdk.DoorbellTrigger

	audioOnce   sync.Once
	audioSensor *sdk.AudioSensor

	tamperOnce   sync.Once
	tamperSensor atomic.Pointer[sdk.TamperSensor]

	chimeMu      sync.Mutex
	chimes       map[int]*reolinkChime
	chimeStoreMu sync.Mutex

	hintMu          sync.Mutex
	connMu          sync.Mutex
	connReported    bool
	connEverSet     bool
	sleeping        bool
	disconnectTimer *time.Timer

	connGen uint64
}

func (p *ReolinkPlugin) initializeCamera(dev *sdk.CameraDevice) {
	p.mu.Lock()
	if _, exists := p.cameras[dev.ID()]; exists {
		p.mu.Unlock()
		return
	}
	b := p.bridge
	p.mu.Unlock()

	if b == nil {
		return
	}

	settings := loadSettings(dev.Storage())
	if settings.Host == "" && settings.UID == "" {
		p.Logger.Warn("Camera", dev.Name(), "has no stored connection settings, skipping")
		return
	}

	cam := &reolinkCamera{dev: dev, settings: settings, logger: dev.Logger()}
	if err := cam.initialize(b); err != nil {
		p.Logger.Error("Failed to initialize camera", dev.Name(), ":", err)
		return
	}

	p.mu.Lock()
	p.cameras[dev.ID()] = cam
	p.mu.Unlock()
}

func (c *reolinkCamera) initialize(b *bridge.Bridge) error {
	c.bridge = b
	c.mainsPowered.Store(c.settings.MainsPowered)
	c.hasTalk.Store(c.settings.HasTalk)
	c.watchMainsPowered()
	if err := c.dev.Implement(&cameraImplementation{cam: c}); err != nil {
		return err
	}
	if err := c.setupSensors(); err != nil {
		return err
	}

	c.watchDisabled = c.dev.OnPropertyChange("disabled").Subscribe(func(e sdk.PropertyChangeEvent) {
		if e.NewCamera.Disabled {
			c.deactivate(b)
			return
		}
		if err := c.activate(b); err != nil {
			c.logger.Error("Failed to connect the camera:", err)
		}
	})

	if c.dev.Disabled() {
		c.logger.Log("Camera is disabled, staying disconnected")
		return nil
	}
	return c.activate(b)
}

func (c *reolinkCamera) activate(b *bridge.Bridge) error {
	c.activeMu.Lock()
	defer c.activeMu.Unlock()

	if _, err := c.cam(); err == nil {
		return nil
	}

	liveCatchUp := time.Duration(c.settings.LiveCatchUpSeconds) * time.Second
	channel, _ := c.recorderPosition()
	bridgeCam, err := b.AddCamera(bridge.CameraConfig{
		Name:           c.dev.ID(),
		Logger:         bridgeLogger{c.logger},
		Host:           c.settings.Host,
		UID:            c.settings.UID,
		Username:       c.settings.Username,
		Password:       c.settings.Password,
		Channel:        channel,
		Lens:           c.settings.Lens,
		Streams:        c.settings.Streams,
		IdleDisconnect: true,
		BatteryCamera:  c.settings.BatteryCamera,
		MainsPowered:   c.mainsPowered.Load(),
		AudioHints:     c.loadAudioHints(),
		LiveCatchUp:    &liveCatchUp,
	})
	if err != nil {
		return err
	}
	c.camMu.Lock()
	c.bridgeCam = bridgeCam
	c.camMu.Unlock()

	c.watchLiveCatchUp(bridgeCam)
	c.subscribeEvents(bridgeCam)
	return nil
}

func (c *reolinkCamera) deactivate(b *bridge.Bridge) {
	c.activeMu.Lock()
	defer c.activeMu.Unlock()

	c.camMu.Lock()
	if c.bridgeCam == nil {
		c.camMu.Unlock()
		return
	}
	c.bridgeCam = nil
	c.camMu.Unlock()

	c.connMu.Lock()
	if c.disconnectTimer != nil {
		c.disconnectTimer.Stop()
		c.disconnectTimer = nil
	}
	c.connGen++
	wasReported := c.connReported
	c.connReported = false
	c.connMu.Unlock()

	if err := b.RemoveCamera(c.dev.ID()); err != nil {
		c.logger.Warn("Failed to remove bridge camera:", err)
	}
	if wasReported {
		_ = c.dev.Disconnect()
	}
}

func (c *reolinkCamera) cam() (*bridge.Camera, error) {
	c.camMu.RLock()
	defer c.camMu.RUnlock()
	if c.bridgeCam == nil {
		return nil, fmt.Errorf("camera %s is disabled", c.dev.Name())
	}
	return c.bridgeCam, nil
}

func (c *reolinkCamera) control(do func(ctx context.Context, cam *bridge.Camera) error) error {
	ctx, cancel := context.WithTimeout(context.Background(), controlTimeout)
	defer cancel()
	cam, err := c.cam()
	if err != nil {
		return err
	}
	return do(ctx, cam)
}

func (c *reolinkCamera) watchMainsPowered() {
	schema := mainsPoweredSchema(!c.settings.BatteryCamera, func(newValue, _ any) any {
		powered := truthy(newValue, false)
		if powered == c.mainsPowered.Swap(powered) {
			return newValue
		}
		if powered {
			c.logger.Log("Camera is permanently powered, keeping the connection open")
		} else {
			c.logger.Log("Camera runs on its battery, letting it sleep between events")
		}
		go func() {
			c.deactivate(c.bridge)
			if c.dev.Disabled() {
				return
			}
			if err := c.activate(c.bridge); err != nil {
				c.logger.Error("Failed to reconnect the camera:", err)
			}
		}()
		return newValue
	})
	if err := c.dev.Storage().ChangeSchema(storageKeyMainsPowered, &schema); err != nil {
		c.logger.Warn("Failed to make the power setting live:", err)
	}
}

func (c *reolinkCamera) watchLiveCatchUp(bridgeCam *bridge.Camera) {
	schema := liveCatchUpSchema(func(newValue, _ any) any {
		seconds, ok := toInt(newValue)
		if !ok {
			return newValue
		}
		bridgeCam.SetLiveCatchUp(time.Duration(seconds) * time.Second)
		c.logger.Log("Catch up to live set to", seconds, "seconds")
		return newValue
	})
	if err := c.dev.Storage().ChangeSchema(storageKeyLiveCatchUp, &schema); err != nil {
		c.logger.Warn("Failed to make the catch-up setting live:", err)
	}
}

func (c *reolinkCamera) release(b *bridge.Bridge) {
	if c.watchDisabled != nil {
		c.watchDisabled.Dispose()
	}
	c.deactivate(b)
}

func (c *reolinkCamera) setupSensors() error {
	c.motionSensor = sdk.NewMotionSensor("Reolink Motion")
	if err := c.dev.AddSensor(c.motionSensor); err != nil {
		return err
	}

	if c.settings.HasAI {
		c.objectSensor = sdk.NewObjectSensor("Reolink AI Detection")
		if err := c.dev.AddSensor(c.objectSensor); err != nil {
			return err
		}
	}

	if c.settings.HasDoorbell {
		c.doorbellSensor = sdk.NewDoorbellTrigger("Reolink Doorbell")
		if err := c.dev.AddSensor(c.doorbellSensor); err != nil {
			return err
		}
		c.doorbellOnce.Do(func() {})
	}

	if c.settings.HasTamper {
		if err := c.addTamperSensor(); err != nil {
			return err
		}
	}
	for _, stored := range c.loadChimes() {
		if err := c.addChime(stored); err != nil {
			return err
		}
	}

	// the channel's own camera shows the battery of a dual-lens camera
	if c.settings.BatteryCamera && c.settings.Lens == 0 {
		c.batterySensor = sdk.NewBatteryInfo("Reolink Battery")
		c.batterySensor.SetCapabilities([]string{sdk.BatteryCapabilityLowBattery, sdk.BatteryCapabilityCharging})
		if err := c.dev.AddSensor(c.batterySensor); err != nil {
			return err
		}
	}

	if c.settings.HasSiren {
		if err := c.dev.AddSensor(newReolinkSiren(c)); err != nil {
			return err
		}
	}
	if c.settings.HasSpotlight {
		c.spotlight = newReolinkSpotlight(c)
		if err := c.dev.AddSensor(c.spotlight); err != nil {
			return err
		}
	}
	if c.settings.HasPTZ {
		c.ptz = newReolinkPTZ(c)
		if err := c.dev.AddSensor(c.ptz); err != nil {
			return err
		}
	}
	return nil
}

func (c *reolinkCamera) subscribeEvents(bridgeCam *bridge.Camera) {
	bridgeCam.OnMotion(func(event bridge.MotionEvent) {
		c.motionSensor.ReportDetections(event.Active, nil)
		c.reportObjects(event)
		c.reportSounds(event)
	})

	bridgeCam.OnDoorbell(func() {
		c.doorbellOnce.Do(func() {
			// the Support report can miss the doorbell, the first press adds the sensor
			sensor := sdk.NewDoorbellTrigger("Reolink Doorbell")
			if err := c.dev.AddSensor(sensor); err != nil {
				c.logger.Error("Failed to add doorbell sensor:", err)
				return
			}
			c.doorbellSensor = sensor
		})
		if c.doorbellSensor != nil {
			_ = c.doorbellSensor.Trigger()
		}
	})

	bridgeCam.OnTamper(func(tampered bool) {
		if sensor := c.tamperSensor.Load(); sensor != nil {
			sensor.SetDetected(tampered)
		}
	})

	bridgeCam.OnBattery(func(state bridge.BatteryState) {
		if c.batterySensor == nil {
			return
		}
		c.batterySensor.SetLevel(state.Percent)
		switch {
		case state.Charging:
			c.batterySensor.SetCharging(sdk.ChargingStateCharging)
		case state.Full:
			c.batterySensor.SetCharging(sdk.ChargingStateFull)
		default:
			c.batterySensor.SetCharging(sdk.ChargingStateNotCharging)
		}
		c.batterySensor.SetLow(state.LowPower)
	})

	bridgeCam.OnFloodlight(func(on bool) {
		if c.spotlight == nil {
			return
		}
		if on {
			_ = c.spotlight.LightControl.SetOn()
		} else {
			_ = c.spotlight.LightControl.SetOff()
		}
	})

	bridgeCam.OnSleep(func(sleeping bool) {
		c.connMu.Lock()
		c.sleeping = sleeping
		c.connMu.Unlock()
		c.logger.Log("Camera sleep state:", sleeping)
	})

	bridgeCam.OnAudioHint(c.storeAudioHint)

	bridgeCam.OnRecorderChannels(c.followChannel)

	bridgeCam.OnConnection(c.handleConnection)
}

func (c *reolinkCamera) loadAudioHints() map[string]bridge.AudioHint {
	raw, _ := c.dev.Storage().GetValue(storageKeyAudioHints).(string)
	if raw == "" {
		return nil
	}

	var hints map[string]bridge.AudioHint
	if err := json.Unmarshal([]byte(raw), &hints); err != nil {
		c.logger.Warn("Failed to parse stored audio hints:", err)
		return nil
	}
	return hints
}

func (c *reolinkCamera) storeAudioHint(profile string, hint bridge.AudioHint) {
	c.hintMu.Lock()
	defer c.hintMu.Unlock()

	hints := c.loadAudioHints()
	if hints == nil {
		hints = make(map[string]bridge.AudioHint)
	}
	if existing, ok := hints[profile]; ok && existing == hint {
		return
	}
	hints[profile] = hint

	raw, err := json.Marshal(hints)
	if err != nil {
		return
	}
	if err := c.dev.Storage().SetValue(storageKeyAudioHints, string(raw)); err != nil {
		c.logger.Warn("Failed to persist audio hints:", err)
	}
}

func (c *reolinkCamera) handleConnection(connected bool) {
	// a dropped Baichuan session is routine and the camera refuses new logins for a while
	const disconnectGrace = 30 * time.Second

	c.connMu.Lock()
	defer c.connMu.Unlock()

	if connected {
		if c.disconnectTimer != nil {
			c.disconnectTimer.Stop()
			c.disconnectTimer = nil
		}
		c.connGen++
		if !c.connEverSet || !c.connReported {
			c.connEverSet = true
			c.connReported = true
			go func() { _ = c.dev.Connect() }()
		}
		// the stored flag can still be the schema default, the camera's own answer wins
		c.capsOnce.Do(func() { go c.refreshCapabilities() })
		if c.ptz != nil && c.sleepsBetweenEvents() {
			go c.ptz.refreshPresets()
		}
		return
	}

	if c.disconnectTimer != nil {
		return
	}
	gen := c.connGen
	c.disconnectTimer = time.AfterFunc(disconnectGrace, func() {
		c.connMu.Lock()
		// a sleeping battery camera drops the connection by design, that is standby
		stillReported := gen == c.connGen && c.connReported && !c.sleeping
		if gen == c.connGen {
			c.disconnectTimer = nil
		}
		if stillReported {
			c.connReported = false
		}
		c.connMu.Unlock()
		if stillReported {
			_ = c.dev.Disconnect()
		}
	})
}

func (c *reolinkCamera) recorderPosition() (channel int, uid string) {
	c.settingsMu.RLock()
	defer c.settingsMu.RUnlock()
	return c.settings.Channel, c.settings.ChannelUID
}

func (c *reolinkCamera) followChannel(infos []baichuan.ChannelInfo) {
	channel, uid := c.recorderPosition()
	// both channels of a Duo carry its UID, so a list without this channel could pull it onto the other lens
	if !slices.ContainsFunc(infos, func(info baichuan.ChannelInfo) bool { return info.Channel == channel }) {
		return
	}
	if uid == "" {
		c.learnChannelUID(connectedUID(infos, channel))
		return
	}
	target, ok := baichuan.ChannelOfUID(infos, uid)
	if !ok || target == channel || !c.moving.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer c.moving.Store(false)
		c.moveToChannel(channel, target)
	}()
}

func (c *reolinkCamera) learnChannelUID(uid string) {
	if uid == "" {
		return
	}
	c.settingsMu.Lock()
	learned := c.settings.ChannelUID == ""
	if learned {
		c.settings.ChannelUID = uid
	}
	c.settingsMu.Unlock()
	if !learned {
		return
	}
	if err := c.dev.Storage().SetValue(storageKeyChannelUID, uid); err != nil {
		c.logger.Warn("Failed to store the camera's UID:", err)
	}
}

func (c *reolinkCamera) moveToChannel(from int, to int) {
	if err := c.dev.Storage().SetValue(storageKeyChannel, to); err != nil {
		c.logger.Warn("Failed to store the camera's new channel:", err)
		return
	}
	c.logger.Log(fmt.Sprintf("The recorder moved this camera from CH%d to CH%d, following it", from+1, to+1))

	c.settingsMu.Lock()
	c.settings.Channel = to
	c.settingsMu.Unlock()

	c.deactivate(c.bridge)
	if c.dev.Disabled() {
		return
	}
	if err := c.activate(c.bridge); err != nil {
		c.logger.Error("Failed to reconnect the camera:", err)
	}
}

func (c *reolinkCamera) sleepsBetweenEvents() bool {
	return c.settings.BatteryCamera && !c.mainsPowered.Load()
}

func (c *reolinkCamera) refreshCapabilities() {
	if c.settings.Lens > 0 && c.ptz == nil {
		return
	}
	cam, err := c.cam()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), capabilitiesTimeout)
	defer cancel()
	caps, err := cam.Capabilities(ctx)
	if err != nil {
		c.logger.Warn("Failed to read the camera's capabilities:", err)
		return
	}
	if c.ptz != nil {
		c.ptz.singleAxis.Store(!caps.Diagonal)
	}
	// speaker, tamper and chimes belong to the channel's own camera
	if c.settings.Lens > 0 {
		return
	}
	c.refreshTalk(caps.Talk)
	if caps.Tamper {
		c.enableTamper()
	}
	if caps.Chime && !c.refreshChimes(ctx, cam) && !c.sleepsBetweenEvents() {
		time.AfterFunc(chimeRetryDelay, c.retryChimes)
	}
}

func (c *reolinkCamera) addTamperSensor() error {
	var err error
	c.tamperOnce.Do(func() {
		sensor := sdk.NewTamperSensor("Reolink Tamper")
		if err = c.dev.AddSensor(sensor); err == nil {
			c.tamperSensor.Store(sensor)
		}
	})
	return err
}

func (c *reolinkCamera) enableTamper() {
	if c.settings.HasTamper {
		return
	}
	if err := c.addTamperSensor(); err != nil {
		c.logger.Error("Failed to add tamper sensor:", err)
		return
	}
	if err := c.dev.Storage().SetValue(storageKeyHasTamper, true); err != nil {
		c.logger.Warn("Failed to persist tamper support:", err)
	}
}

func (c *reolinkCamera) refreshTalk(talk bool) {
	if c.hasTalk.Swap(talk) == talk {
		return
	}
	if err := c.dev.Storage().SetValue(storageKeyHasTalk, talk); err != nil {
		c.logger.Warn("Failed to persist two-way audio support:", err)
	}
	if talk {
		c.logger.Log("Camera has a speaker, two-way audio is available from the next stream start")
	} else {
		c.logger.Log("Camera has no speaker, two-way audio is off from the next stream start")
	}
}

func (c *reolinkCamera) reportObjects(event bridge.MotionEvent) {
	if c.objectSensor == nil {
		return
	}

	detections := make([]sdk.Detection, 0, len(event.AITypes))
	for _, aiType := range event.AITypes {
		label, ok := objectLabel(aiType)
		if !ok || slices.ContainsFunc(detections, func(d sdk.Detection) bool { return d.Label == label }) {
			continue
		}
		detections = append(detections, sdk.Detection{Label: label, Confidence: 1})
	}
	if len(detections) == 0 {
		c.objectSensor.ReportDetections(false, nil)
		return
	}

	tracked := make([]sdk.TrackedDetection, 0, len(detections))
	for _, detection := range detections {
		tracked = append(tracked, sdk.TrackedDetection{Detection: detection})
	}
	c.objectSensor.ReportDetections(true, tracked)
}

func (c *reolinkCamera) reportSounds(event bridge.MotionEvent) {
	detections := make([]sdk.Detection, 0, len(event.AITypes))
	for _, aiType := range event.AITypes {
		if label, ok := audioLabel(aiType); ok {
			detections = append(detections, sdk.Detection{Label: label, Confidence: 1})
		}
	}

	if len(detections) == 0 {
		if c.audioSensor != nil {
			c.audioSensor.ReportDetections(false, nil)
		}
		return
	}

	// no capability bit says whether a camera can hear, the first sound adds the sensor
	c.audioOnce.Do(func() {
		sensor := sdk.NewAudioSensor("Reolink Audio Detection")
		if err := c.dev.AddSensor(sensor); err != nil {
			c.logger.Error("Failed to add audio sensor:", err)
			return
		}
		c.audioSensor = sensor
	})
	if c.audioSensor != nil {
		c.audioSensor.ReportDetections(true, detections)
	}
}

func audioLabel(aiType string) (string, bool) {
	if aiType == "cry" {
		return "cry", true
	}
	return "", false
}

func objectLabel(aiType string) (string, bool) {
	switch aiType {
	case "people":
		return "person", true
	case "vehicle", "non-motor vehicle":
		return "vehicle", true
	case "dog_cat":
		return "animal", true
	case "cry":
		return "", false
	default:
		return aiType, true
	}
}

type cameraImplementation struct {
	cam *reolinkCamera
}

var _ sdk.StreamingInterface = (*cameraImplementation)(nil)
var _ sdk.SnapshotInterface = (*cameraImplementation)(nil)

func (i *cameraImplementation) StreamUrl(sourceID string) (string, error) {
	source := i.cam.dev.GetSourceByID(sourceID)
	if source == nil {
		return "", fmt.Errorf("unknown source %q", sourceID)
	}
	cam, err := i.cam.cam()
	if err != nil {
		return "", err
	}
	if !i.cam.hasTalk.Load() {
		return cam.StreamURL(source.Name()), nil
	}
	return cam.TwoWayURL(source.Name()), nil
}

func (i *cameraImplementation) Snapshot(_ string, _ bool) ([]byte, error) {
	cam, err := i.cam.cam()
	if err != nil {
		return nil, err
	}
	timeout := snapshotTimeout
	if i.cam.sleepsBetweenEvents() {
		timeout = sleepingSnapshotTimeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return cam.Snapshot(ctx)
}

const (
	storageKeyHost          = "host"
	storageKeyUID           = "uid"
	storageKeyUsername      = "username"
	storageKeyPassword      = "password"
	storageKeyStreams       = "streams"
	storageKeyBatteryCamera = "batteryCamera"
	storageKeyHasSiren      = "hasSiren"
	storageKeyHasSpotlight  = "hasSpotlight"
	storageKeyHasTalk       = "hasTalk"
	storageKeyHasPTZ        = "hasPTZ"
	storageKeyPTZPan        = "ptzPan"
	storageKeyPTZTilt       = "ptzTilt"
	storageKeyPTZZoom       = "ptzZoom"
	storageKeyHasDoorbell   = "hasDoorbell"
	storageKeyHasTamper     = "hasTamper"
	storageKeyChimes        = "chimes"
	storageKeyHasAI         = "hasAI"
	storageKeyChannel       = "channel"
	storageKeyChannelUID    = "channelUID"
	storageKeyLens          = "lens"
	storageKeyAudioHints    = "audioHints"
	storageKeyLiveCatchUp   = "liveCatchUpSeconds"
	storageKeyMainsPowered  = "mainsPowered"
)

// the bridge default, written for cameras adopted before the setting existed
const defaultLiveCatchUpSeconds = 3

func liveCatchUpSchema(onSet func(newValue, oldValue any) any) sdk.JsonSchema {
	storeTrue := true
	return sdk.JsonSchema{
		Type:         sdk.JsonSchemaTypeNumber,
		Key:          storageKeyLiveCatchUp,
		Title:        "Catch Up To Live (seconds)",
		Description:  "A camera that cannot send its video in time falls behind. Once the picture trails live by this many seconds, the old pictures are skipped and the stream continues at the next full frame. Skipped seconds are missing from recordings too, so set 0 to keep everything and accept the delay.",
		DefaultValue: defaultLiveCatchUpSeconds,
		Minimum:      sdk.Float64(0),
		Maximum:      sdk.Float64(60),
		Store:        &storeTrue,
		OnSet:        onSet,
	}
}

func mainsPoweredSchema(hidden bool, onSet func(newValue, oldValue any) any) sdk.JsonSchema {
	storeTrue := true
	return sdk.JsonSchema{
		Type:         sdk.JsonSchemaTypeBoolean,
		Key:          storageKeyMainsPowered,
		Title:        "Permanently Powered",
		Description:  "Battery cameras are left alone between events so they can sleep, and report what they see by push. Turn this on if the camera is wired permanently, for example a doorbell on its bell transformer. It then keeps a connection like a mains camera, which reacts faster and opens the live view quicker, but would empty a battery within a day.",
		DefaultValue: false,
		Hidden:       hidden,
		Store:        &storeTrue,
		OnSet:        onSet,
	}
}

func ensureStorageSchemas(storage *sdk.DeviceStorage) {
	storeTrue := true
	storage.DefineSchemas([]sdk.JsonSchema{
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         storageKeyHost,
			Title:       "IP Address",
			Description: "Camera IP for the Baichuan connection (port 9000). Changes apply after a plugin restart.",
			Store:       &storeTrue,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         storageKeyUID,
			Title:       "UID",
			Description: "Reolink UID, used for broadcast connection when no IP is set. Changes apply after a plugin restart.",
			Store:       &storeTrue,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         storageKeyUsername,
			Title:       "Username",
			Description: "Username of the camera's local account. Changes apply after a plugin restart.",
			Store:       &storeTrue,
		},
		{
			Type:        sdk.JsonSchemaTypeString,
			Key:         storageKeyPassword,
			Title:       "Password",
			Description: "Password of the camera's local account. Changes apply after a plugin restart.",
			Format:      sdk.StringFormatPassword,
			Store:       &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeArray,
			Key:    storageKeyStreams,
			Title:  "Stream Profiles",
			Hidden: true,
			Store:  &storeTrue,
			Items: &sdk.JsonSchema{
				Type:  sdk.JsonSchemaTypeString,
				Title: "Stream Profile",
			},
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyBatteryCamera,
			Title:  "Battery Camera",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyHasSiren,
			Title:  "Siren",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyHasSpotlight,
			Title:  "Spotlight",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:         sdk.JsonSchemaTypeBoolean,
			Key:          storageKeyHasTalk,
			Title:        "Two-Way Audio",
			DefaultValue: true,
			Hidden:       true,
			Store:        &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyHasPTZ,
			Title:  "PTZ",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyPTZPan,
			Title:  "PTZ Pan",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyPTZTilt,
			Title:  "PTZ Tilt",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyPTZZoom,
			Title:  "PTZ Zoom",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyHasDoorbell,
			Title:  "Doorbell",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyHasTamper,
			Title:  "Tamper Detection",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeBoolean,
			Key:    storageKeyHasAI,
			Title:  "AI Detection",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeNumber,
			Key:    storageKeyChannel,
			Title:  "Channel",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeString,
			Key:    storageKeyChannelUID,
			Title:  "Camera UID",
			Hidden: true,
			Store:  &storeTrue,
		},
		{
			Type:   sdk.JsonSchemaTypeNumber,
			Key:    storageKeyLens,
			Title:  "Lens",
			Hidden: true,
			Store:  &storeTrue,
		},
		liveCatchUpSchema(nil),
		mainsPoweredSchema(!boolValue(storage, storageKeyBatteryCamera), nil),
	})
}

func persistSettings(storage *sdk.DeviceStorage, settings cameraSettings) error {
	ensureStorageSchemas(storage)
	values := map[string]any{
		storageKeyHost:          settings.Host,
		storageKeyUID:           settings.UID,
		storageKeyUsername:      settings.Username,
		storageKeyPassword:      settings.Password,
		storageKeyStreams:       settings.Streams,
		storageKeyBatteryCamera: settings.BatteryCamera,
		storageKeyHasSiren:      settings.HasSiren,
		storageKeyHasSpotlight:  settings.HasSpotlight,
		storageKeyHasTalk:       settings.HasTalk,
		storageKeyHasPTZ:        settings.HasPTZ,
		storageKeyPTZPan:        settings.PTZPan,
		storageKeyPTZTilt:       settings.PTZTilt,
		storageKeyPTZZoom:       settings.PTZZoom,
		storageKeyHasDoorbell:   settings.HasDoorbell,
		storageKeyHasTamper:     settings.HasTamper,
		storageKeyHasAI:         settings.HasAI,
		storageKeyChannel:       settings.Channel,
		storageKeyChannelUID:    settings.ChannelUID,
		storageKeyLens:          settings.Lens,
		storageKeyLiveCatchUp:   settings.LiveCatchUpSeconds,
		storageKeyMainsPowered:  settings.MainsPowered,
	}
	for key, value := range values {
		if err := storage.SetValue(key, value); err != nil {
			return fmt.Errorf("persist camera setting %s: %w", key, err)
		}
	}
	return nil
}

func loadSettings(storage *sdk.DeviceStorage) cameraSettings {
	ensureStorageSchemas(storage)
	settings := cameraSettings{
		Host:          stringValue(storage, storageKeyHost),
		UID:           stringValue(storage, storageKeyUID),
		Username:      stringValue(storage, storageKeyUsername),
		Password:      stringValue(storage, storageKeyPassword),
		BatteryCamera: boolValue(storage, storageKeyBatteryCamera),
		HasSiren:      boolValue(storage, storageKeyHasSiren),
		HasSpotlight:  boolValue(storage, storageKeyHasSpotlight),
		HasTalk:       boolValue(storage, storageKeyHasTalk),
		HasPTZ:        boolValue(storage, storageKeyHasPTZ),
		PTZPan:        boolValue(storage, storageKeyPTZPan),
		PTZTilt:       boolValue(storage, storageKeyPTZTilt),
		PTZZoom:       boolValue(storage, storageKeyPTZZoom),
		HasDoorbell:   boolValue(storage, storageKeyHasDoorbell),
		HasTamper:     boolValue(storage, storageKeyHasTamper),
		HasAI:         boolValue(storage, storageKeyHasAI),
		MainsPowered:  boolValue(storage, storageKeyMainsPowered),
		ChannelUID:    stringValue(storage, storageKeyChannelUID),
	}
	if v, ok := toInt(storage.GetValue(storageKeyChannel)); ok {
		settings.Channel = v
	}
	if v, ok := toInt(storage.GetValue(storageKeyLens)); ok {
		settings.Lens = v
	}
	settings.LiveCatchUpSeconds = defaultLiveCatchUpSeconds
	if v, ok := toInt(storage.GetValue(storageKeyLiveCatchUp)); ok {
		settings.LiveCatchUpSeconds = v
	}

	switch v := storage.GetValue(storageKeyStreams).(type) {
	case []string:
		settings.Streams = v
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok {
				settings.Streams = append(settings.Streams, s)
			}
		}
	}
	return settings
}

func stringValue(storage *sdk.DeviceStorage, key string) string {
	v, _ := storage.GetValue(key).(string)
	return v
}

func boolValue(storage *sdk.DeviceStorage, key string) bool {
	v, _ := storage.GetValue(key).(bool)
	return v
}
