-- 1.7 shop: worn title, bubble colour and send animation as JSON item ids (see src/cosmetics.ts). NULL = none.
ALTER TABLE users ADD COLUMN cosmetics TEXT;
