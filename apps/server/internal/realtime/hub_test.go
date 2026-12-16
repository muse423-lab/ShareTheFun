package realtime

import (
	"encoding/json"
	"io"
	"log/slog"
	"testing"

	"github.com/google/uuid"
)

func testHub(bufSize int) *Hub {
	h := NewHub(slog.New(slog.NewTextHandler(io.Discard, nil)))
	h.SetBufferSize(bufSize)
	return h
}

func TestPublishAssignsMonotonicSeq(t *testing.T) {
	h := testHub(10)
	room := uuid.New()

	for want := int64(1); want <= 3; want++ {
		ev, err := h.Publish(room, TypeChatNew, map[string]string{"text": "hi"})
		if err != nil {
			t.Fatalf("Publish: %v", err)
		}
		if ev.Seq != want {
			t.Fatalf("seq = %d, want %d", ev.Seq, want)
		}
		if ev.RoomID != room.String() {
			t.Fatalf("roomId = %q", ev.RoomID)
		}
	}
	if got := h.CurrentSeq(room); got != 3 {
		t.Fatalf("CurrentSeq = %d, want 3", got)
	}
}

func TestEventsAfterReplaysBuffer(t *testing.T) {
	h := testHub(5)
	room := uuid.New()
	for i := 0; i < 8; i++ {
		if _, err := h.Publish(room, TypeChatNew, map[string]int{"n": i}); err != nil {
			t.Fatal(err)
		}
	}

	// Buffer holds seq 4..8, so afterSeq=3 (needing 4..8) is still resumable.
	events, ok := h.EventsAfter(room, 3)
	if !ok {
		t.Fatal("EventsAfter(3) should be resumable")
	}
	if len(events) != 5 || events[0].Seq != 4 || events[4].Seq != 8 {
		t.Fatalf("unexpected events: %+v", events)
	}

	events, ok = h.EventsAfter(room, 4)
	if !ok || len(events) != 4 || events[0].Seq != 5 {
		t.Fatalf("EventsAfter(4) = %+v, %v", events, ok)
	}

	// afterSeq=2 would need event 3, which was evicted: snapshot required.
	if _, ok := h.EventsAfter(room, 2); ok {
		t.Fatal("EventsAfter(2) should require a snapshot")
	}

	// Up-to-date client gets an empty replay instead of a snapshot.
	events, ok = h.EventsAfter(room, 8)
	if !ok || len(events) != 0 {
		t.Fatalf("EventsAfter(8) = %v, %v; want empty, true", events, ok)
	}

	// Future sequence is invalid.
	if _, ok := h.EventsAfter(room, 9); ok {
		t.Fatal("EventsAfter(9) should fail")
	}
}

func TestEventsAfterEmptyRoom(t *testing.T) {
	h := testHub(5)
	room := uuid.New()
	events, ok := h.EventsAfter(room, 0)
	if !ok || len(events) != 0 {
		t.Fatalf("EventsAfter(0) on empty room = %v, %v", events, ok)
	}
	if _, ok := h.EventsAfter(room, 1); ok {
		t.Fatal("afterSeq ahead of empty room should fail")
	}
}

func TestJoinLeavePresence(t *testing.T) {
	h := testHub(10)
	room := uuid.New()
	alice, bob := uuid.New(), uuid.New()

	a1, first := h.Join(room, alice)
	if !first {
		t.Fatal("first connection for alice should report firstConnection=true")
	}
	a2, first := h.Join(room, alice)
	if first {
		t.Fatal("second connection for alice must not report firstConnection=true")
	}
	if _, first := h.Join(room, bob); !first {
		t.Fatal("bob's first connection should report firstConnection=true")
	}
	if got := h.OnlineCount(room); got != 2 {
		t.Fatalf("OnlineCount = %d, want 2", got)
	}

	if last := h.Leave(a1); last {
		t.Fatal("alice still has another connection")
	}
	select {
	case <-a1.Done():
	default:
		t.Fatal("left client should be closed")
	}
	if last := h.Leave(a2); !last {
		t.Fatal("alice's last connection should report lastConnection=true")
	}
	if got := h.OnlineCount(room); got != 1 {
		t.Fatalf("OnlineCount = %d, want 1", got)
	}
}

func TestPublishFansOutEnvelope(t *testing.T) {
	h := testHub(10)
	room := uuid.New()
	client, _ := h.Join(room, uuid.New())

	ev, err := h.Publish(room, TypeChatNew, map[string]string{"hello": "world"})
	if err != nil {
		t.Fatal(err)
	}

	select {
	case frame := <-client.Messages():
		var env Envelope
		if err := json.Unmarshal(frame, &env); err != nil {
			t.Fatalf("unmarshal frame: %v", err)
		}
		if env.V != ProtocolVersion || env.Type != TypeChatNew || env.Seq != ev.Seq {
			t.Fatalf("unexpected envelope: %+v", env)
		}
		var payload map[string]string
		if err := json.Unmarshal(env.Payload, &payload); err != nil || payload["hello"] != "world" {
			t.Fatalf("unexpected payload: %s (%v)", env.Payload, err)
		}
	default:
		t.Fatal("expected a frame to be queued for the client")
	}
}

func TestSlowConsumerIsClosed(t *testing.T) {
	h := testHub(10)
	room := uuid.New()
	client, _ := h.Join(room, uuid.New())

	// Fill the send buffer and then one more to trigger eviction.
	for i := 0; i < clientSendBuffer+1; i++ {
		client.Send([]byte("frame"))
	}
	select {
	case <-client.Done():
	default:
		t.Fatal("slow consumer should be closed")
	}
}

func TestCloseRoomDropsClients(t *testing.T) {
	h := testHub(10)
	room := uuid.New()
	client, _ := h.Join(room, uuid.New())
	if _, err := h.Publish(room, TypeChatNew, nil); err != nil {
		t.Fatal(err)
	}

	h.CloseRoom(room)
	select {
	case <-client.Done():
	default:
		t.Fatal("client should be closed when room closes")
	}
	if got := h.CurrentSeq(room); got != 0 {
		t.Fatalf("closed room should reset state, seq = %d", got)
	}
	if got := h.OnlineCount(room); got != 0 {
		t.Fatalf("OnlineCount after close = %d", got)
	}
}

func TestSendToUserTargetsOnlyOneUser(t *testing.T) {
	h := testHub(10)
	room := uuid.New()
	alice, bob := uuid.New(), uuid.New()
	aliceClient, _ := h.Join(room, alice)
	bobClient, _ := h.Join(room, bob)

	h.SendToUser(room, bob, TypeRTCSignalEvent, map[string]string{"kind": "offer"})

	select {
	case frame := <-bobClient.Messages():
		var env Envelope
		if err := json.Unmarshal(frame, &env); err != nil {
			t.Fatal(err)
		}
		if env.Type != TypeRTCSignalEvent || env.Seq != 0 || env.RoomID != room.String() {
			t.Fatalf("unexpected relay envelope: %+v", env)
		}
	default:
		t.Fatal("target user should receive the relayed frame")
	}
	select {
	case <-aliceClient.Messages():
		t.Fatal("other users must not receive the targeted frame")
	default:
	}
	// Unknown users/rooms are silently ignored.
	h.SendToUser(room, uuid.New(), TypeRTCSignalEvent, nil)
	h.SendToUser(uuid.New(), bob, TypeRTCSignalEvent, nil)
}
