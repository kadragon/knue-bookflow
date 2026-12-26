-- The deployed Worker reads numeric IDs (including Set<number> membership)
-- and writes library_biblio_id. Keep that column and its conflict signature
-- during rollout. Mirror canonical KNUE integers both ways while an old
-- sync can overlap a new write. Never coerce opaque IDs or Sejong IDs.
CREATE TABLE planned_loans_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id),
    library_biblio_id INTEGER,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    publisher TEXT,
    year TEXT,
    isbn TEXT,
    cover_url TEXT,
    material_type TEXT,
    branch_volumes TEXT NOT NULL DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    library TEXT NOT NULL DEFAULT 'knue' CHECK (library IN ('knue', 'sejong')),
    catalog_id TEXT,
    CHECK (catalog_id IS NOT NULL OR (library = 'knue' AND library_biblio_id IS NOT NULL)),
    UNIQUE (user_id, library, catalog_id),
    UNIQUE (user_id, library_biblio_id)
);

INSERT INTO planned_loans_new
SELECT *, 'knue', CAST(library_biblio_id AS TEXT) FROM planned_loans;
UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'planned_loans')
WHERE name = 'planned_loans_new' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'planned_loans');
DROP TABLE planned_loans;
ALTER TABLE planned_loans_new RENAME TO planned_loans;
CREATE INDEX idx_planned_loans_user_created_at ON planned_loans(user_id, created_at DESC, id DESC);

CREATE TRIGGER planned_loans_legacy_insert AFTER INSERT ON planned_loans
WHEN NEW.library = 'knue' AND (
    NEW.catalog_id IS NULL OR (
        CAST(NEW.catalog_id AS INTEGER) BETWEEN 1 AND 9007199254740991
        AND CAST(CAST(NEW.catalog_id AS INTEGER) AS TEXT) = NEW.catalog_id
    )
)
BEGIN
    UPDATE planned_loans
    SET catalog_id = COALESCE(NEW.catalog_id, CAST(NEW.library_biblio_id AS TEXT)),
        library_biblio_id = COALESCE(NEW.library_biblio_id, CAST(NEW.catalog_id AS INTEGER))
    WHERE id = NEW.id;
END;

CREATE TABLE planned_loan_dismissals_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id),
    library_biblio_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    library TEXT NOT NULL DEFAULT 'knue' CHECK (library IN ('knue', 'sejong')),
    catalog_id TEXT,
    CHECK (catalog_id IS NOT NULL OR (library = 'knue' AND library_biblio_id IS NOT NULL)),
    UNIQUE (user_id, library, catalog_id),
    UNIQUE (user_id, library_biblio_id)
);

INSERT INTO planned_loan_dismissals_new
SELECT *, 'knue', CAST(library_biblio_id AS TEXT) FROM planned_loan_dismissals;
UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'planned_loan_dismissals')
WHERE name = 'planned_loan_dismissals_new' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'planned_loan_dismissals');
DROP TABLE planned_loan_dismissals;
ALTER TABLE planned_loan_dismissals_new RENAME TO planned_loan_dismissals;

CREATE TRIGGER planned_loan_dismissals_legacy_insert AFTER INSERT ON planned_loan_dismissals
WHEN NEW.library = 'knue' AND (
    NEW.catalog_id IS NULL OR (
        CAST(NEW.catalog_id AS INTEGER) BETWEEN 1 AND 9007199254740991
        AND CAST(CAST(NEW.catalog_id AS INTEGER) AS TEXT) = NEW.catalog_id
    )
)
BEGIN
    UPDATE planned_loan_dismissals
    SET catalog_id = COALESCE(NEW.catalog_id, CAST(NEW.library_biblio_id AS TEXT)),
        library_biblio_id = COALESCE(NEW.library_biblio_id, CAST(NEW.catalog_id AS INTEGER))
    WHERE id = NEW.id;
END;
