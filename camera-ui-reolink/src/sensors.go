package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sync"
	"sync/atomic"
	"time"

	sdk "github.com/cameraui/sdk/go"

	"github.com/shareed2k/reolinkproxy/pkg/baichuan"
	"github.com/shareed2k/reolinkproxy/pkg/bridge"
)

const controlTimeout = 10 * time.Second

var errPTZUnsupported = errors.New("the camera does not take PTZ commands")

type reolinkSiren struct {
	*sdk.SirenControl
	cam *reolinkCamera
}

func newReolinkSiren(cam *reolinkCamera) *reolinkSiren {
	return &reolinkSiren{
		SirenControl: sdk.NewSirenControl("Reolink Siren"),
		cam:          cam,
	}
}

func (s *reolinkSiren) SetActive() error {
	if err := s.cam.control(func(ctx context.Context, cam *bridge.Camera) error { return cam.SetSiren(ctx, true) }); err != nil {
		return fmt.Errorf("activate siren: %w", err)
	}
	return s.SirenControl.SetActive()
}

func (s *reolinkSiren) SetInactive() error {
	if err := s.cam.control(func(ctx context.Context, cam *bridge.Camera) error { return cam.SetSiren(ctx, false) }); err != nil {
		return fmt.Errorf("deactivate siren: %w", err)
	}
	return s.SirenControl.SetInactive()
}

type reolinkSpotlight struct {
	*sdk.LightControl
	cam *reolinkCamera
}

func newReolinkSpotlight(cam *reolinkCamera) *reolinkSpotlight {
	return &reolinkSpotlight{
		LightControl: sdk.NewLightControl("Reolink Spotlight"),
		cam:          cam,
	}
}

func (s *reolinkSpotlight) SetOn() error {
	if err := s.cam.control(func(ctx context.Context, cam *bridge.Camera) error { return cam.SetWhiteLed(ctx, true) }); err != nil {
		return fmt.Errorf("turn spotlight on: %w", err)
	}
	return s.LightControl.SetOn()
}

func (s *reolinkSpotlight) SetOff() error {
	if err := s.cam.control(func(ctx context.Context, cam *bridge.Camera) error { return cam.SetWhiteLed(ctx, false) }); err != nil {
		return fmt.Errorf("turn spotlight off: %w", err)
	}
	return s.LightControl.SetOff()
}

const presetRefreshInterval = time.Minute

// a repeated move restarts the motor ramp, the camera keeps moving until the next command anyway
const ptzRepeatWindow = 2 * time.Second

type ptzMove struct {
	command string
	speed   int
}

type reolinkPTZ struct {
	*sdk.PTZControl
	cam         *reolinkCamera
	unsupported atomic.Bool
	singleAxis  atomic.Bool
	baseCaps    []string

	presetMu  sync.Mutex
	presetIDs map[string]int

	moveMu     sync.Mutex
	lastMove   ptzMove
	lastMoveAt time.Time

	stop     chan struct{}
	stopOnce sync.Once
}

func newReolinkPTZ(cam *reolinkCamera) *reolinkPTZ {
	s := &reolinkPTZ{
		PTZControl: sdk.NewPTZControl("Reolink PTZ"),
		cam:        cam,
	}

	var caps []string
	if cam.settings.PTZPan {
		caps = append(caps, string(sdk.PTZCapabilityPan))
	}
	if cam.settings.PTZTilt {
		caps = append(caps, string(sdk.PTZCapabilityTilt))
	}
	if cam.settings.PTZZoom {
		caps = append(caps, string(sdk.PTZCapabilityZoom))
	}
	s.baseCaps = caps
	s.SetCapabilities(caps)
	return s
}

func (s *reolinkPTZ) OnStart() {
	s.stop = make(chan struct{})
	go func() {
		ticker := time.NewTicker(presetRefreshInterval)
		defer ticker.Stop()
		for {
			// a read would wake a sleeping camera, it gets one on each connect instead
			if !s.cam.sleepsBetweenEvents() {
				s.refreshPresets()
			}
			select {
			case <-s.stop:
				return
			case <-ticker.C:
			}
		}
	}()
}

func (s *reolinkPTZ) OnStop() {
	s.stopOnce.Do(func() {
		if s.stop != nil {
			close(s.stop)
		}
	})
}

func (s *reolinkPTZ) refreshPresets() {
	if s.unsupported.Load() {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), controlTimeout)
	defer cancel()

	cam, err := s.cam.cam()
	if err != nil {
		return
	}
	presets, err := cam.PTZPresets(ctx)
	if err != nil {
		s.cam.logger.Debug("Failed to read PTZ presets:", err)
		return
	}

	names := make([]string, 0, len(presets))
	ids := make(map[string]int, len(presets))
	for _, preset := range presets {
		// a duplicate name would make one of them unreachable
		if _, taken := ids[preset.Name]; taken {
			continue
		}
		ids[preset.Name] = preset.ID
		names = append(names, preset.Name)
	}

	s.presetMu.Lock()
	s.presetIDs = ids
	s.presetMu.Unlock()

	if !equalStrings(names, s.GetPresets()) {
		s.SetPresets(names)
		s.cam.logger.Debug("PTZ presets:", names)
	}

	caps := s.baseCaps
	if len(names) > 0 {
		caps = append(append([]string(nil), s.baseCaps...), string(sdk.PTZCapabilityPresets))
	}
	if !equalStrings(caps, s.GetCapabilities()) {
		s.SetCapabilities(caps)
	}
}

func (s *reolinkPTZ) SetTargetPreset(name string) error {
	if name == "" {
		return nil
	}

	s.presetMu.Lock()
	id, ok := s.presetIDs[name]
	s.presetMu.Unlock()
	if !ok {
		return fmt.Errorf("unknown PTZ preset %q", name)
	}

	if err := s.cam.control(func(ctx context.Context, cam *bridge.Camera) error { return cam.PTZPreset(ctx, id) }); err != nil {
		return fmt.Errorf("move to PTZ preset %q: %w", name, err)
	}
	s.forgetMove()
	return s.PTZControl.SetTargetPreset(name)
}

func equalStrings(a []string, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (s *reolinkPTZ) SetVelocity(value sdk.PTZDirection) error {
	if s.unsupported.Load() {
		return errPTZUnsupported
	}

	if s.singleAxis.Load() {
		value = dominantAxis(value)
	}
	command, speed := ptzCommand(value)
	if s.repeatsMove(ptzMove{command: command, speed: speed}) {
		return nil
	}

	start := time.Now()
	if err := s.cam.control(func(ctx context.Context, cam *bridge.Camera) error { return cam.PTZ(ctx, command, speed) }); err != nil {
		s.forgetMove()
		var statusErr *baichuan.StatusError
		if errors.As(err, &statusErr) && s.unsupported.CompareAndSwap(false, true) {
			s.cam.logger.Warn("Camera rejected PTZ command (not a PTZ model?), disabling PTZ control. Re-adopt the camera without PTZ to remove the sensor.")
			return errPTZUnsupported
		}
		return fmt.Errorf("PTZ %s: %w", command, err)
	}
	s.cam.logger.Trace(fmt.Sprintf("PTZ %s %d (pan %.2f, tilt %.2f, zoom %.2f), camera answered in %d ms",
		command, speed, value.PanSpeed, value.TiltSpeed, value.ZoomSpeed, time.Since(start).Milliseconds()))
	s.SetMoving(command != "Stop")
	return s.PTZControl.SetVelocity(value)
}

func (s *reolinkPTZ) repeatsMove(move ptzMove) bool {
	s.moveMu.Lock()
	defer s.moveMu.Unlock()

	now := time.Now()
	repeat := move.command != "Stop" && move == s.lastMove && now.Sub(s.lastMoveAt) < ptzRepeatWindow
	s.lastMove = move
	s.lastMoveAt = now
	return repeat
}

func (s *reolinkPTZ) forgetMove() {
	s.moveMu.Lock()
	s.lastMove = ptzMove{}
	s.moveMu.Unlock()
}

func dominantAxis(direction sdk.PTZDirection) sdk.PTZDirection {
	if math.Abs(direction.PanSpeed) >= math.Abs(direction.TiltSpeed) {
		direction.TiltSpeed = 0
	} else {
		direction.PanSpeed = 0
	}
	return direction
}

func ptzCommand(direction sdk.PTZDirection) (string, int) {
	pan, tilt, zoom := direction.PanSpeed, direction.TiltSpeed, direction.ZoomSpeed

	magnitude := math.Max(math.Abs(pan), math.Abs(tilt))
	if math.Abs(zoom) > magnitude {
		if zoom > 0 {
			return "ZoomInc", ptzSpeed(zoom)
		}
		return "ZoomDec", ptzSpeed(zoom)
	}
	if magnitude < 0.05 {
		return "Stop", 0
	}

	var command string
	switch {
	case math.Abs(tilt) < 0.3*math.Abs(pan):
		command = pick(pan > 0, "Right", "Left")
	case math.Abs(pan) < 0.3*math.Abs(tilt):
		command = pick(tilt > 0, "Up", "Down")
	default:
		command = pick(pan > 0, "Right", "Left") + pick(tilt > 0, "Up", "Down")
	}
	return command, ptzSpeed(magnitude)
}

func ptzSpeed(v float64) int {
	speed := min(max(int(math.Round(math.Abs(v)*32)), 1), 32)
	return speed
}

func pick(cond bool, a string, b string) string {
	if cond {
		return a
	}
	return b
}
