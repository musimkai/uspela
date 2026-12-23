-- За сколько минут до визита ещё можно записаться самой.
ALTER TABLE masters ADD COLUMN lead_minutes int NOT NULL DEFAULT 120 CHECK (lead_minutes BETWEEN 0 AND 10080);
-- Перерыв между визитами. NULL значит «мастер не выбирал»: с выездом 60 минут, иначе 0.
ALTER TABLE masters ADD COLUMN break_minutes int CHECK (break_minutes BETWEEN 0 AND 480);

-- Клиентки, от которых мастер больше не принимает записи.
CREATE TABLE blocks (
  master_id  bigint NOT NULL REFERENCES masters ON DELETE CASCADE,
  client_id  bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (master_id, client_id)
);

-- Удалённый профиль: строка остаётся ради чужой истории записей, личных данных в ней нет.
ALTER TABLE users ADD COLUMN deleted_at timestamptz;
ALTER TABLE masters DROP CONSTRAINT masters_status_check;
ALTER TABLE masters ADD CONSTRAINT masters_status_check CHECK (status IN ('draft', 'published', 'paused', 'hidden', 'deleted'));
-- О ком сообщение: по этой ссылке убираем имя, когда человек удаляет профиль.
ALTER TABLE messages ADD COLUMN about_id bigint REFERENCES users ON DELETE SET NULL;
CREATE INDEX ON messages (about_id) WHERE about_id IS NOT NULL;
