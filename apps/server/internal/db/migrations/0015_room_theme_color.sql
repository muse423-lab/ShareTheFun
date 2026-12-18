-- Per-room theme accent color (#RRGGBB); empty means inherit the global default.
ALTER TABLE rooms ADD COLUMN theme_color TEXT NOT NULL DEFAULT '';
