-- © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
CREATE TABLE admins (
  slug TEXT PRIMARY KEY NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  first TEXT NOT NULL,
  last TEXT NOT NULL,
  business TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  rules TEXT NOT NULL DEFAULT '[]'
);
--> statement-breakpoint
CREATE TABLE sessions (
  digest TEXT PRIMARY KEY NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','client')),
  phone TEXT NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX sessions_expire ON sessions (expires);
--> statement-breakpoint
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL,
  admin TEXT NOT NULL,
  first TEXT NOT NULL,
  last TEXT NOT NULL,
  phone TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  title TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 50),
  cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0,1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_seat_per_client ON bookings (slug,date,time,phone) WHERE cancelled=0;
--> statement-breakpoint
CREATE INDEX bookings_by_client ON bookings (phone,id);
--> statement-breakpoint
CREATE INDEX bookings_by_admin ON bookings (slug,date,time);
--> statement-breakpoint
CREATE TABLE outbox (
  booking_id INTEGER PRIMARY KEY REFERENCES bookings(id),
  event_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  delivered INTEGER NOT NULL DEFAULT 0 CHECK (delivered IN (0,1))
);
--> statement-breakpoint
CREATE INDEX due_events ON outbox (next_attempt) WHERE delivered=0;
--> statement-breakpoint
CREATE TABLE inbox (
  event_key TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  received_at TEXT NOT NULL
);
