CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE users (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  role          text CHECK (role IN ('client', 'master')),
  timezone      text NOT NULL DEFAULT 'Europe/Moscow',
  phone         text,
  is_admin      boolean NOT NULL DEFAULT false,
  consent_at    timestamptz,
  silent_streak int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messenger_accounts (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  messenger        text NOT NULL CHECK (messenger IN ('telegram', 'max', 'dev')),
  external_id      text NOT NULL,
  chat_id          text,
  messages_enabled boolean NOT NULL DEFAULT false,
  UNIQUE (messenger, external_id)
);
CREATE INDEX ON messenger_accounts (user_id);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

-- Вход на сайт через бота: сайт показывает код, человек подтверждает его в мессенджере.
CREATE TABLE login_requests (
  start_hash   text PRIMARY KEY,
  poll_hash    text NOT NULL UNIQUE,
  code         text NOT NULL,
  link_user_id bigint REFERENCES users ON DELETE CASCADE,
  user_id      bigint REFERENCES users ON DELETE CASCADE,
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'confirmed', 'used', 'rejected')),
  expires_at   timestamptz NOT NULL
);

CREATE TABLE categories (
  id   int PRIMARY KEY,
  name text NOT NULL UNIQUE
);
INSERT INTO categories VALUES
  (1, 'Маникюр'), (2, 'Педикюр'), (3, 'Ресницы'), (4, 'Брови'), (5, 'Волосы'),
  (6, 'Макияж'), (7, 'Массаж'), (8, 'Эпиляция'), (9, 'Косметология');

CREATE TABLE masters (
  user_id              bigint PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  first_name           text NOT NULL DEFAULT '',
  last_name            text NOT NULL DEFAULT '',
  about                text NOT NULL DEFAULT '',
  place_type           text CHECK (place_type IN ('salon', 'home', 'visit')),
  salon                text NOT NULL DEFAULT '',
  city                 text NOT NULL DEFAULT '',
  address              text NOT NULL DEFAULT '',
  address_private      text NOT NULL DEFAULT '',
  directions           text NOT NULL DEFAULT '',
  channel              text NOT NULL DEFAULT '',
  timezone             text NOT NULL DEFAULT 'Europe/Moscow',
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'rejected')),
  status_reason        text NOT NULL DEFAULT '',
  published_at         timestamptz,
  windows_reminded_for date
);

CREATE TABLE services (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_id   bigint NOT NULL REFERENCES masters ON DELETE CASCADE,
  category_id int NOT NULL REFERENCES categories,
  name        text NOT NULL,
  price       int NOT NULL CHECK (price >= 0),
  minutes     int NOT NULL CHECK (minutes BETWEEN 5 AND 720),
  active      boolean NOT NULL DEFAULT true
);
CREATE INDEX ON services (master_id) WHERE active;

CREATE TABLE photos (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_id bigint NOT NULL REFERENCES masters ON DELETE CASCADE,
  key       text NOT NULL,
  position  int NOT NULL DEFAULT 0
);
CREATE INDEX ON photos (master_id);

CREATE TABLE windows (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_id bigint NOT NULL REFERENCES masters ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at   timestamptz NOT NULL,
  CHECK (starts_at < ends_at),
  EXCLUDE USING gist (master_id WITH =, tstzrange(starts_at, ends_at) WITH &&)
);

CREATE TABLE bookings (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_id           bigint NOT NULL REFERENCES masters,
  client_id           bigint REFERENCES users,
  manual_name         text NOT NULL DEFAULT '',
  manual_phone        text NOT NULL DEFAULT '',
  comment             text NOT NULL DEFAULT '',
  client_address      text NOT NULL DEFAULT '',
  starts_at           timestamptz NOT NULL,
  ends_at             timestamptz NOT NULL,
  total               int NOT NULL DEFAULT 0,
  status              text NOT NULL CHECK (status IN ('hold', 'pending', 'booked', 'done', 'no_show', 'cancelled')),
  source              text NOT NULL DEFAULT 'self' CHECK (source IN ('self', 'manual', 'waitlist')),
  replaces_id         bigint REFERENCES bookings,
  pending_until       timestamptz,
  cancelled_by        text CHECK (cancelled_by IN ('client', 'master', 'system')),
  cancelled_at        timestamptz,
  late_cancel         boolean NOT NULL DEFAULT false,
  client_confirmed_at timestamptz,
  reminded_24h_at     timestamptz,
  reminded_2h_at      timestamptz,
  created_at          timestamptz NOT NULL,
  CHECK (starts_at < ends_at),
  -- Главная защита от двойной записи. Удержание для очереди занимает время так же, как запись.
  CONSTRAINT bookings_no_overlap EXCLUDE USING gist
    (master_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status IN ('hold', 'pending', 'booked'))
);
CREATE INDEX ON bookings (client_id, starts_at);
CREATE INDEX ON bookings (master_id, starts_at);
CREATE INDEX ON bookings (status, starts_at);

CREATE TABLE booking_services (
  booking_id bigint NOT NULL REFERENCES bookings ON DELETE CASCADE,
  service_id bigint NOT NULL REFERENCES services,
  name       text NOT NULL,
  price      int NOT NULL,
  minutes    int NOT NULL,
  PRIMARY KEY (booking_id, service_id)
);

CREATE TABLE waitlist (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id      bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  master_id      bigint NOT NULL REFERENCES masters ON DELETE CASCADE,
  service_ids    bigint[] NOT NULL,
  minutes        int NOT NULL,
  date           date NOT NULL,
  part           text NOT NULL CHECK (part IN ('any', 'morning', 'evening')),
  client_address text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'asked', 'closed')),
  joined_at      timestamptz NOT NULL
);
CREATE UNIQUE INDEX waitlist_one_active ON waitlist (client_id, master_id, date) WHERE status <> 'closed';
CREATE INDEX ON waitlist (master_id, date, joined_at) WHERE status = 'active';

-- Путь одного освободившегося промежутка по очереди.
CREATE TABLE freed_slots (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_id  bigint NOT NULL REFERENCES masters ON DELETE CASCADE,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  hold_id    bigint REFERENCES bookings,
  state      text NOT NULL CHECK (state IN ('sleeping', 'offering', 'filled', 'public')),
  wake_at    timestamptz,
  root_id    bigint REFERENCES freed_slots,
  -- кто освободил время: ей самой его не предлагаем
  freed_by   bigint REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  closed_at  timestamptz
);
CREATE INDEX ON freed_slots (state) WHERE state IN ('sleeping', 'offering');

CREATE TABLE offers (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  freed_slot_id bigint NOT NULL REFERENCES freed_slots ON DELETE CASCADE,
  waitlist_id   bigint NOT NULL REFERENCES waitlist ON DELETE CASCADE,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  expires_at    timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'withdrawn')),
  booking_id    bigint REFERENCES bookings,
  created_at    timestamptz NOT NULL,
  UNIQUE (freed_slot_id, waitlist_id)
);
CREATE UNIQUE INDEX offers_one_at_a_time ON offers (freed_slot_id) WHERE status = 'pending';

CREATE TABLE reviews (
  booking_id bigint PRIMARY KEY REFERENCES bookings,
  rating     int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text       text NOT NULL DEFAULT '',
  hidden     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);

CREATE TABLE feedback (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  topic      text NOT NULL CHECK (topic IN ('question', 'complaint', 'bug', 'idea')),
  text       text NOT NULL,
  status     text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'closed')),
  reply      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Исходящие сообщения бота. Пишутся в одной транзакции с событием, отправляются отдельно.
CREATE TABLE messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  kind            text NOT NULL,
  text            text NOT NULL,
  buttons         jsonb NOT NULL DEFAULT '[]',
  urgent          boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'site_only', 'failed', 'stale')),
  channel         text,
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  expires_at      timestamptz,
  error           text,
  read_at         timestamptz,
  created_at      timestamptz NOT NULL
);
CREATE INDEX ON messages (next_attempt_at) WHERE status = 'queued';
CREATE INDEX ON messages (user_id, id DESC);
