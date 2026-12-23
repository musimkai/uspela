-- Фото в базе: только для тестового стенда без постоянного диска (PHOTOS_IN_DB=1).
CREATE TABLE files (
  key  text PRIMARY KEY,
  body bytea NOT NULL
);
