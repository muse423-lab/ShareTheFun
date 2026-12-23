package realtime

import (
	"encoding/json"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"
)

const (
	DefaultBufferSize = 200
	clientSendBuffer  = 64
)

// Client is one live WebSocket connection attached to a room.
type Client struct {
	UserID uuid.UUID
	RoomID uuid.UUID

	send chan []byte
	done chan struct{}
	once sync.Once
}

// Messages yields marshalled frames queued for this connection.
func (c *Client) Messages() <-chan []byte { return c.send }

// Done is closed when the client should stop writing (server-side close or
// slow-consumer eviction).
func (c *Client) Done() <-chan struct{} { return c.done }

// Close is idempotent and safe to call from any goroutine.
func (c *Client) Close() {
	c.once.Do(func() { close(c.done) })
}

// Send queues a frame without blocking. A full send buffer means the consumer
// is too slow, so the connection is closed and can reconnect + replay.
func (c *Client) Send(frame []byte) {
	select {
	case <-c.done:
	case c.send <- frame:
	default:
		c.Close()
	}
}

// SendJSON marshals v into an envelope and queues it.
func (c *Client) SendJSON(eventType string, ackID string, payload any) {
	env, err := newEnvelope(eventType, payload)
	if err != nil {
		return
	}
	env.AckID = ackID
	env.TS = time.Now().UnixMilli()
	if roomID := c.RoomID.String(); roomID != "" {
		env.RoomID = roomID
	}
	b, err := json.Marshal(env)
	if err != nil {
		return
	}
	c.Send(b)
}

type roomState struct {
	mu      sync.Mutex
	id      uuid.UUID
	seq     int64
	events  []Event
	bufSize int
	clients map[uuid.UUID]map[*Client]struct{}
}

// Hub owns all live room state. Rooms are created lazily and removed by
// CloseRoom when a room is deleted.
type Hub struct {
	mu      sync.Mutex
	rooms   map[uuid.UUID]*roomState
	bufSize int
	log     *slog.Logger
}

func NewHub(log *slog.Logger) *Hub {
	if log == nil {
		log = slog.Default()
	}
	return &Hub{
		rooms:   make(map[uuid.UUID]*roomState),
		bufSize: DefaultBufferSize,
		log:     log,
	}
}

// SetBufferSize overrides the replay buffer length (used by tests).
func (h *Hub) SetBufferSize(n int) {
	if n < 1 {
		n = 1
	}
	h.bufSize = n
}

func (h *Hub) getOrCreateRoom(roomID uuid.UUID) *roomState {
	h.mu.Lock()
	defer h.mu.Unlock()
	rs, ok := h.rooms[roomID]
	if !ok {
		rs = &roomState{
			id:      roomID,
			bufSize: h.bufSize,
			clients: make(map[uuid.UUID]map[*Client]struct{}),
		}
		h.rooms[roomID] = rs
	}
	return rs
}

func (h *Hub) getRoom(roomID uuid.UUID) *roomState {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.rooms[roomID]
}

// Join registers a connection for userID in roomID and reports whether this is
// the user's first live connection in the room.
func (h *Hub) Join(roomID, userID uuid.UUID) (client *Client, firstConnection bool) {
	rs := h.getOrCreateRoom(roomID)
	rs.mu.Lock()
	defer rs.mu.Unlock()

	client = &Client{
		UserID: userID,
		RoomID: roomID,
		send:   make(chan []byte, clientSendBuffer),
		done:   make(chan struct{}),
	}
	set, ok := rs.clients[userID]
	if !ok {
		set = make(map[*Client]struct{})
		rs.clients[userID] = set
	}
	firstConnection = len(set) == 0
	set[client] = struct{}{}
	return client, firstConnection
}

// Leave removes the connection and reports whether it was the user's last one.
func (h *Hub) Leave(client *Client) (lastConnection bool) {
	client.Close()
	rs := h.getRoom(client.RoomID)
	if rs == nil {
		return false
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	set, ok := rs.clients[client.UserID]
	if !ok {
		return false
	}
	delete(set, client)
	if len(set) > 0 {
		return false
	}
	delete(rs.clients, client.UserID)
	return true
}

// Publish assigns the next room sequence number, appends the event to the
// replay buffer and fans it out to every live connection in the room.
func (h *Hub) Publish(roomID uuid.UUID, eventType string, payload any) (Event, error) {
	rs := h.getOrCreateRoom(roomID)

	var raw json.RawMessage
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return Event{}, err
		}
		raw = b
	} else {
		raw = json.RawMessage("{}")
	}

	rs.mu.Lock()
	rs.seq++
	ev := Event{
		Seq:     rs.seq,
		Type:    eventType,
		RoomID:  roomID.String(),
		TS:      time.Now().UnixMilli(),
		Payload: raw,
	}
	rs.events = append(rs.events, ev)
	if len(rs.events) > rs.bufSize {
		rs.events = rs.events[len(rs.events)-rs.bufSize:]
	}
	frame, err := json.Marshal(Envelope{
		V:       ProtocolVersion,
		Type:    ev.Type,
		Seq:     ev.Seq,
		RoomID:  ev.RoomID,
		TS:      ev.TS,
		Payload: ev.Payload,
	})
	if err == nil {
		for _, set := range rs.clients {
			for c := range set {
				c.Send(frame)
			}
		}
	}
	rs.mu.Unlock()
	return ev, err
}

// EventsAfter returns every buffered event with seq > afterSeq. ok is false
// when afterSeq is ahead of the room or older than the replay buffer, meaning
// the caller must fall back to a full snapshot.
func (h *Hub) EventsAfter(roomID uuid.UUID, afterSeq int64) (events []Event, ok bool) {
	rs := h.getRoom(roomID)
	if rs == nil {
		if afterSeq == 0 {
			return []Event{}, true
		}
		return nil, false
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()

	if afterSeq < 0 || afterSeq > rs.seq {
		return nil, false
	}
	oldest := rs.seq - int64(len(rs.events))
	if afterSeq < oldest {
		return nil, false
	}
	res := make([]Event, 0, len(rs.events))
	for _, ev := range rs.events {
		if ev.Seq > afterSeq {
			res = append(res, ev)
		}
	}
	return res, true
}

// SendToUser delivers an unsequenced envelope to every live connection a
// specific user holds in the room. Used for point-to-point WebRTC signaling.
func (h *Hub) SendToUser(roomID, userID uuid.UUID, eventType string, payload any) {
	rs := h.getRoom(roomID)
	if rs == nil {
		return
	}
	env, err := newEnvelope(eventType, payload)
	if err != nil {
		return
	}
	env.V = ProtocolVersion
	env.RoomID = roomID.String()
	env.TS = time.Now().UnixMilli()
	frame, err := json.Marshal(env)
	if err != nil {
		return
	}
	rs.mu.Lock()
	for c := range rs.clients[userID] {
		c.Send(frame)
	}
	rs.mu.Unlock()
}

// SendToUserEverywhere delivers an unsequenced envelope to every live
// connection a user currently holds in any room. Used for account
// notifications that are not scoped to one room's event stream.
func (h *Hub) SendToUserEverywhere(userID uuid.UUID, eventType string, payload any) {
	env, err := newEnvelope(eventType, payload)
	if err != nil {
		return
	}
	env.V = ProtocolVersion
	env.TS = time.Now().UnixMilli()
	frame, err := json.Marshal(env)
	if err != nil {
		return
	}
	h.mu.Lock()
	rooms := make([]*roomState, 0, len(h.rooms))
	for _, rs := range h.rooms {
		rooms = append(rooms, rs)
	}
	h.mu.Unlock()
	for _, rs := range rooms {
		rs.mu.Lock()
		for c := range rs.clients[userID] {
			c.Send(frame)
		}
		rs.mu.Unlock()
	}
}

// CurrentSeq returns the latest sequence number assigned in the room.
func (h *Hub) CurrentSeq(roomID uuid.UUID) int64 {
	rs := h.getRoom(roomID)
	if rs == nil {
		return 0
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.seq
}

// OnlineUserIDs returns the IDs of users with at least one live connection.
func (h *Hub) OnlineUserIDs(roomID uuid.UUID) []string {
	rs := h.getRoom(roomID)
	if rs == nil {
		return []string{}
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	ids := make([]string, 0, len(rs.clients))
	for uid := range rs.clients {
		ids = append(ids, uid.String())
	}
	sort.Strings(ids)
	return ids
}

// OnlineCount returns the number of distinct online users in the room.
func (h *Hub) OnlineCount(roomID uuid.UUID) int {
	rs := h.getRoom(roomID)
	if rs == nil {
		return 0
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return len(rs.clients)
}

// DisconnectUser closes every live connection a user holds in the room, for
// example after they leave or are removed. Presence cleanup happens in each
// connection's own teardown path.
func (h *Hub) DisconnectUser(roomID, userID uuid.UUID) {
	rs := h.getRoom(roomID)
	if rs == nil {
		return
	}
	rs.mu.Lock()
	for c := range rs.clients[userID] {
		c.Close()
	}
	rs.mu.Unlock()
}

// CloseRoom disconnects all clients and drops the room's live state.
func (h *Hub) CloseRoom(roomID uuid.UUID) {
	h.mu.Lock()
	rs, ok := h.rooms[roomID]
	if ok {
		delete(h.rooms, roomID)
	}
	h.mu.Unlock()
	if !ok {
		return
	}
	rs.mu.Lock()
	for _, set := range rs.clients {
		for c := range set {
			c.Close()
		}
	}
	rs.clients = make(map[uuid.UUID]map[*Client]struct{})
	rs.mu.Unlock()
}
