-- Одна заявка ждёт до пяти дней. Место в очереди у каждого дня своё: добавленный позже день не обгоняет других.
CREATE TABLE waitlist_days (
  waitlist_id bigint NOT NULL REFERENCES waitlist ON DELETE CASCADE,
  date        date NOT NULL,
  joined_at   timestamptz NOT NULL,
  PRIMARY KEY (waitlist_id, date)
);
CREATE INDEX ON waitlist_days (date);
INSERT INTO waitlist_days SELECT id, date, joined_at FROM waitlist;

-- Начало визита в минутах от полуночи, обе границы включены.
ALTER TABLE waitlist
  ADD COLUMN time_from int NOT NULL DEFAULT 0,
  ADD COLUMN time_to   int NOT NULL DEFAULT 1440;
UPDATE waitlist SET time_to = 839 WHERE part = 'morning';
UPDATE waitlist SET time_from = 840 WHERE part = 'evening';
ALTER TABLE waitlist ADD CHECK (time_from >= 0 AND time_from <= time_to AND time_to <= 1440);
DROP INDEX waitlist_one_active;
ALTER TABLE waitlist DROP COLUMN date, DROP COLUMN part, DROP COLUMN joined_at;
CREATE INDEX ON waitlist (master_id) WHERE status = 'active';
CREATE INDEX ON waitlist (client_id) WHERE status <> 'closed';

-- unreachable: бот не смог написать, поэтому время не держали и молчанием это не считаем.
ALTER TABLE offers DROP CONSTRAINT offers_status_check;
ALTER TABLE offers ADD CONSTRAINT offers_status_check CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'withdrawn', 'unreachable'));
ALTER TABLE messages ADD COLUMN offer_id bigint REFERENCES offers ON DELETE SET NULL;
CREATE INDEX ON messages (offer_id) WHERE offer_id IS NOT NULL;
