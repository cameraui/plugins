package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"time"

	sdk "github.com/cameraui/sdk/go"

	"github.com/shareed2k/reolinkproxy/pkg/bridge"
)

// reolink chimes know volume levels 0 to 4
const chimeVolumeStep = 25

const chimeRetryDelay = 2 * time.Minute

// the index is the tone id at the chime
var chimeTones = []sdk.SensorPropertyChoice{
	{Value: "citybird", Label: "City bird"},
	{Value: "originaltune", Label: "Original tune"},
	{Value: "pianokey", Label: "Piano key"},
	{Value: "loop", Label: "Loop"},
	{Value: "attraction", Label: "Attraction"},
	{Value: "hophop", Label: "Hop hop"},
	{Value: "goodday", Label: "Good day"},
	{Value: "operetta", Label: "Operetta"},
	{Value: "moonlight", Label: "Moonlight"},
	{Value: "waybackhome", Label: "Way back home"},
}

type storedChime struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Tone string `json:"tone"`
}

type reolinkChime struct {
	*sdk.ChimeControl
	cam *reolinkCamera
	id  int
}

func newReolinkChime(cam *reolinkCamera, stored storedChime) *reolinkChime {
	name := stored.Name
	if name == "" {
		name = "Reolink Chime"
	}
	step := float64(chimeVolumeStep)
	chime := &reolinkChime{
		ChimeControl: sdk.NewChimeControl(name,
			sdk.WithNativeID(fmt.Sprintf("%s:chime:%d", cam.dev.ID(), stored.ID)),
			sdk.WithPropertySpec(sdk.ChimePropertyTone, &sdk.PropertySpecOverride{Choices: chimeTones}),
			sdk.WithPropertySpec(sdk.ChimePropertyVolume, &sdk.PropertySpecOverride{Step: &step}),
		),
		cam: cam,
		id:  stored.ID,
	}
	chime.SetCapabilities([]string{sdk.ChimeCapabilityVolume})
	chime.ChimeControl.SetTone(stored.Tone)
	return chime
}

func (s *reolinkChime) Play() {
	ctx, cancel := context.WithTimeout(context.Background(), controlTimeout)
	defer cancel()
	cam, err := s.cam.cam()
	if err != nil {
		s.cam.logger.Error("Failed to ring chime:", err)
		return
	}
	if err := cam.RingChime(ctx, s.id, chimeToneID(s.GetTone())); err != nil {
		s.cam.logger.Error("Failed to ring chime:", err)
		return
	}
	s.ChimeControl.Play()
}

func (s *reolinkChime) SetTone(value string) {
	s.ChimeControl.SetTone(value)
	s.cam.storeChimeTone(s.id, value)
}

func (s *reolinkChime) SetVolume(value int) {
	ctx, cancel := context.WithTimeout(context.Background(), controlTimeout)
	defer cancel()
	cam, err := s.cam.cam()
	if err != nil {
		s.cam.logger.Error("Failed to set chime volume:", err)
		return
	}
	level := int(math.Round(float64(max(0, min(100, value))) / chimeVolumeStep))
	if err := cam.SetChimeVolume(ctx, s.id, level); err != nil {
		s.cam.logger.Error("Failed to set chime volume:", err)
		return
	}
	s.ChimeControl.SetVolume(level * chimeVolumeStep)
}

func (s *reolinkChime) refreshVolume(ctx context.Context, cam *bridge.Camera) {
	params, err := cam.ChimeParams(ctx, s.id)
	if err != nil {
		s.cam.logger.Warn("Failed to read chime volume:", err)
		return
	}
	s.ChimeControl.SetVolume(params.Volume * chimeVolumeStep)
}

func (c *reolinkCamera) addChime(stored storedChime) error {
	chime := newReolinkChime(c, stored)
	if err := c.dev.AddSensor(chime); err != nil {
		return err
	}
	c.chimeMu.Lock()
	if c.chimes == nil {
		c.chimes = make(map[int]*reolinkChime)
	}
	c.chimes[stored.ID] = chime
	c.chimeMu.Unlock()
	return nil
}

func (c *reolinkCamera) chime(id int) *reolinkChime {
	c.chimeMu.Lock()
	defer c.chimeMu.Unlock()
	return c.chimes[id]
}

func (c *reolinkCamera) retryChimes() {
	cam, err := c.cam()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), capabilitiesTimeout)
	defer cancel()
	c.refreshChimes(ctx, cam)
}

func (c *reolinkCamera) refreshChimes(ctx context.Context, cam *bridge.Camera) bool {
	chimes, err := cam.Chimes(ctx)
	if err != nil {
		c.logger.Warn("Failed to list the doorbell's chimes:", err)
		return false
	}
	// an NVR can answer with no chimes right after login, that must not drop the stored ones
	if len(chimes) == 0 {
		return false
	}
	tones, err := cam.ChimeVisitorTones(ctx)
	if err != nil {
		c.logger.Warn("Failed to read the chime tones:", err)
	}

	c.chimeStoreMu.Lock()
	known := make(map[int]storedChime)
	for _, stored := range c.loadChimes() {
		known[stored.ID] = stored
	}
	next := make([]storedChime, 0, len(chimes))
	for _, found := range chimes {
		stored, ok := known[found.ID]
		if !ok {
			stored.Tone = chimeToneName(tones[found.ID])
		}
		stored.ID, stored.Name = found.ID, found.Name
		next = append(next, stored)
	}
	c.storeChimes(next)
	c.chimeStoreMu.Unlock()

	for _, stored := range next {
		if c.chime(stored.ID) == nil {
			if err := c.addChime(stored); err != nil {
				c.logger.Error("Failed to add chime:", err)
				continue
			}
		}
		c.chime(stored.ID).refreshVolume(ctx, cam)
	}
	return true
}

func (c *reolinkCamera) loadChimes() []storedChime {
	raw, _ := c.dev.Storage().GetValue(storageKeyChimes).(string)
	if raw == "" {
		return nil
	}
	var chimes []storedChime
	if err := json.Unmarshal([]byte(raw), &chimes); err != nil {
		c.logger.Warn("Failed to parse stored chimes:", err)
		return nil
	}
	return chimes
}

func (c *reolinkCamera) storeChimes(chimes []storedChime) {
	raw, err := json.Marshal(chimes)
	if err != nil {
		return
	}
	if err := c.dev.Storage().SetValue(storageKeyChimes, string(raw)); err != nil {
		c.logger.Warn("Failed to persist chimes:", err)
	}
}

func (c *reolinkCamera) storeChimeTone(id int, tone string) {
	c.chimeStoreMu.Lock()
	defer c.chimeStoreMu.Unlock()
	chimes := c.loadChimes()
	for i := range chimes {
		if chimes[i].ID == id {
			chimes[i].Tone = tone
		}
	}
	c.storeChimes(chimes)
}

func chimeToneID(name string) int {
	return max(0, slices.IndexFunc(chimeTones, func(tone sdk.SensorPropertyChoice) bool {
		return tone.Value == name
	}))
}

func chimeToneName(id int) string {
	if id < 0 || id >= len(chimeTones) {
		id = 0
	}
	name, _ := chimeTones[id].Value.(string)
	return name
}
