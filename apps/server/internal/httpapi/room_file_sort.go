package httpapi

import (
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/roomfilesort"
)

// roomFileSortEntry maps a room_files row to the shared comparator input.
func roomFileSortEntry(f db.RoomFile) roomfilesort.Entry {
	return roomfilesort.Entry{
		Kind:      f.Kind,
		Name:      f.Name,
		CreatedAt: f.CreatedAt,
		ID:        f.ID.String(),
	}
}

// sortRoomFiles stably sorts room files with the single shared comparator.
// Both the file list API and watch auto-next candidate ordering use this.
func sortRoomFiles(files []db.RoomFile) {
	roomfilesort.Sort(files, roomFileSortEntry)
}
