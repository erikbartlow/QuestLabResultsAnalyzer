CREATE TABLE IF NOT EXISTS workspace_patient (
    slot TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    patient_key BINARY(32) NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO workspace_patient (slot) VALUES (1);

CREATE TABLE IF NOT EXISTS lab_reports (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    document_key BINARY(32) NOT NULL UNIQUE,
    collected DATE NOT NULL,
    reported DATE NULL,
    fasting VARCHAR(12) NOT NULL,
    INDEX (collected, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS lab_results (
    report_id BIGINT NOT NULL,
    position SMALLINT UNSIGNED NOT NULL,
    panel VARCHAR(140) NOT NULL,
    analyte VARCHAR(140) NOT NULL,
    result_text VARCHAR(180) NOT NULL,
    numeric_value DECIMAL(30,12) NULL,
    comparator VARCHAR(3) NOT NULL,
    unit VARCHAR(100) NOT NULL,
    reference_text VARCHAR(300) NOT NULL,
    flag VARCHAR(2) NOT NULL,
    source_page SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY (report_id, position),
    FOREIGN KEY (report_id) REFERENCES lab_reports(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
