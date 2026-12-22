-- 1.7: name colour bought with credits (#rrggbb). NULL = none. A custom role's name colour wins over it.
ALTER TABLE users ADD COLUMN name_color TEXT;
