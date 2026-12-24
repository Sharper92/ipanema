-- © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
-- Initial schema for a new PostgreSQL database. The sample calendars remain
-- in the application until their owners publish a revised schedule.
CREATE TABLE admins (
  slug text PRIMARY KEY,
  phone text NOT NULL UNIQUE,
  first text NOT NULL,
  last text NOT NULL,
  business text NOT NULL,
  version integer NOT NULL DEFAULT 0,
  rules text NOT NULL DEFAULT '[]'
);

CREATE TABLE sessions (
  digest text PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('admin', 'client')),
  phone text NOT NULL,
  expires bigint NOT NULL
);
CREATE INDEX sessions_expire ON sessions (expires);

CREATE TABLE bookings (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  slug text NOT NULL,
  admin text NOT NULL,
  first text NOT NULL,
  last text NOT NULL,
  phone text NOT NULL,
  date text NOT NULL,
  time text NOT NULL,
  title text NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 50),
  cancelled integer NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1))
);
CREATE UNIQUE INDEX one_seat_per_client ON bookings (slug, date, time, phone) WHERE cancelled = 0;
CREATE INDEX bookings_by_client ON bookings (phone, id);
CREATE INDEX bookings_by_admin ON bookings (slug, date, time);

CREATE TABLE outbox (
  booking_id integer PRIMARY KEY REFERENCES bookings(id),
  event_key text NOT NULL UNIQUE,
  created_at text NOT NULL,
  payload text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt bigint NOT NULL DEFAULT 0,
  delivered integer NOT NULL DEFAULT 0 CHECK (delivered IN (0, 1))
);
CREATE INDEX due_events ON outbox (next_attempt) WHERE delivered = 0;

CREATE TABLE inbox (
  event_key text PRIMARY KEY,
  payload text NOT NULL,
  received_at text NOT NULL
);
