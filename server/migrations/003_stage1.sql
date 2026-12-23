-- Проверки мастеров больше нет: анкета публикуется сразу. paused — пауза мастера, hidden — скрыта после жалобы.
ALTER TABLE masters DROP CONSTRAINT masters_status_check;
UPDATE masters SET status = 'published', published_at = COALESCE(published_at, now()) WHERE status = 'review';
UPDATE masters SET status = CASE WHEN published_at IS NULL THEN 'draft' ELSE 'hidden' END WHERE status = 'rejected';
ALTER TABLE masters ADD CONSTRAINT masters_status_check CHECK (status IN ('draft', 'published', 'paused', 'hidden'));

-- Клиентка не согласна с неявкой: визит считается состоявшимся, отметить снова нельзя.
ALTER TABLE bookings ADD COLUMN no_show_disputed_at timestamptz;
