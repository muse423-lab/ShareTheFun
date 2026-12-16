package httpapi

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/db"
)

// snapshotStore adapts sqlc queries to activity.SnapshotStore.
type snapshotStore struct {
	q *db.Queries
}

// NewSnapshotStore returns an activity.SnapshotStore backed by PostgreSQL.
func NewSnapshotStore(q *db.Queries) snapshotStore { return snapshotStore{q: q} }

func (s snapshotStore) LoadRoomSnapshot(ctx context.Context, roomID uuid.UUID) ([]byte, int64, bool, error) {
	row, err := s.q.GetRoomSnapshot(ctx, roomID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, false, nil
	}
	if err != nil {
		return nil, 0, false, err
	}
	return row.State, row.Seq, true, nil
}

func (s snapshotStore) SaveRoomSnapshot(ctx context.Context, roomID uuid.UUID, seq int64, state []byte) error {
	return s.q.UpsertRoomSnapshot(ctx, db.UpsertRoomSnapshotParams{
		RoomID: roomID,
		Seq:    seq,
		State:  state,
	})
}
