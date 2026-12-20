-- ============================================================================
-- MUN COMPUTER — Migration 012: Universal Reference System (FINAL v2)
-- Engine: MySQL 8.0 (InnoDB, utf8mb4_unicode_ci)
--
-- Additive, idempotent migration (ZERO record deletion, ZERO renumbering):
--   1. Creates/extends ref_prefix_registry (with gapless + cutover_date columns).
--   2. Creates ref_counters (atomic counter keyed by PREFIX ONLY — no year/FY).
--   3. Creates ref_idempotency_keys (replay-safe idempotency store).
--   4. Seeds all 31 active business & voucher/GST prefixes (use_new_reference = 0),
--      RESERVED prefix (MC), and LEGACY prefixes (including FB).
--   5. Adds nullable reference_no + UNIQUE index (multiple NULLs allowed in MySQL 8.0)
--      to existing business-record tables where missing.
--   6. NEVER alters existing primary keys, existing IDs, users, or auth tables.
-- ============================================================================

USE `mun_computer_db`;
SET NAMES utf8mb4;
SET time_zone = '+05:30';

CREATE TABLE IF NOT EXISTS `ref_prefix_registry` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `prefix` VARCHAR(16) NOT NULL,
  `record_type` VARCHAR(64) NOT NULL,
  `entity_name` VARCHAR(64) NOT NULL,
  `table_name` VARCHAR(64) NULL,
  `module_name` VARCHAR(64) NOT NULL,
  `generator_type` ENUM('universal_sequence', 'legacy_fy_sequence', 'legacy_master_code', 'external_frozen') NOT NULL DEFAULT 'universal_sequence',
  `status` ENUM('active', 'inactive', 'reserved', 'legacy') NOT NULL DEFAULT 'active',
  `use_new_reference` TINYINT(1) NOT NULL DEFAULT 0,
  `gapless` TINYINT(1) NOT NULL DEFAULT 0,
  `cutover_date` DATE NULL,
  `legacy_prefix` VARCHAR(16) NULL,
  `notes` VARCHAR(255) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ref_prefix_registry_prefix` (`prefix`),
  UNIQUE KEY `uq_ref_prefix_registry_record_type` (`record_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Ensure gapless & cutover_date exist if table was created by v1 migration
DROP PROCEDURE IF EXISTS `sp_mun_upgrade_ref_registry_012`;
DELIMITER $$
CREATE PROCEDURE `sp_mun_upgrade_ref_registry_012`()
BEGIN
  DECLARE v_has_gapless INT DEFAULT 0;
  DECLARE v_has_cutover INT DEFAULT 0;

  SELECT COUNT(*) INTO v_has_gapless FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ref_prefix_registry' AND COLUMN_NAME = 'gapless';
  IF v_has_gapless = 0 THEN
    ALTER TABLE `ref_prefix_registry` ADD COLUMN `gapless` TINYINT(1) NOT NULL DEFAULT 0 AFTER `use_new_reference`;
  END IF;

  SELECT COUNT(*) INTO v_has_cutover FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ref_prefix_registry' AND COLUMN_NAME = 'cutover_date';
  IF v_has_cutover = 0 THEN
    ALTER TABLE `ref_prefix_registry` ADD COLUMN `cutover_date` DATE NULL AFTER `gapless`;
  END IF;
END$$
DELIMITER ;
CALL `sp_mun_upgrade_ref_registry_012`();
DROP PROCEDURE IF EXISTS `sp_mun_upgrade_ref_registry_012`;

CREATE TABLE IF NOT EXISTS `ref_counters` (
  `prefix` VARCHAR(8) NOT NULL,
  `last_serial` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`prefix`),
  CONSTRAINT `fk_ref_counters_prefix` FOREIGN KEY (`prefix`)
    REFERENCES `ref_prefix_registry` (`prefix`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ref_idempotency_keys` (
  `idempotency_key` VARCHAR(160) NOT NULL,
  `prefix` VARCHAR(8) NOT NULL,
  `reference_no` VARCHAR(32) NOT NULL,
  `fy` VARCHAR(16) NOT NULL,
  `created_at_ist` VARCHAR(40) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`idempotency_key`),
  UNIQUE KEY `uq_ref_idempotency_reference_no` (`reference_no`),
  KEY `idx_ref_idempotency_prefix` (`prefix`),
  CONSTRAINT `fk_ref_idempotency_prefix` FOREIGN KEY (`prefix`)
    REFERENCES `ref_prefix_registry` (`prefix`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed 31 active business & voucher/GST prefixes (use_new_reference = 0 until verified & promoted)
INSERT INTO `ref_prefix_registry`
  (`prefix`, `record_type`, `entity_name`, `table_name`, `module_name`, `generator_type`, `status`, `use_new_reference`, `gapless`, `cutover_date`, `legacy_prefix`, `notes`)
VALUES
  ('CU', 'CUSTOMER', 'Customer', 'customers', 'erp', 'universal_sequence', 'active', 0, 0, NULL, 'MCC', 'New customers get MC-CU-NNNNNNNNN; Referral Code = REF-<serial>.'),
  ('AP', 'APPLICATION', 'Application', 'erp_applications', 'erp', 'universal_sequence', 'active', 0, 0, NULL, 'MCA', 'All 600+ services share AP; service stored in service_id.'),
  ('RC', 'RECEIPT', 'Receipt', 'transactions', 'erp', 'universal_sequence', 'active', 0, 1, NULL, 'MCR', 'Gapless payment receipts across ERP counters.'),
  ('IN', 'INVOICE', 'Invoice / GST Tax Invoice', 'transactions', 'erp', 'universal_sequence', 'active', 0, 1, '2027-04-01', 'MCI', 'Gapless GST invoice series. Accountant approval before cutover.'),
  ('CM', 'GST_CREDIT_NOTE', 'GST Credit Note', 'transactions', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Separate gapless GST Credit Note series.'),
  ('DN', 'GST_DEBIT_NOTE', 'GST Debit Note', 'transactions', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Separate gapless GST Debit Note series.'),
  ('RF', 'REFUND', 'Refund', 'erp_refunds', 'erp', 'universal_sequence', 'active', 0, 1, NULL, 'MCRF', 'Gapless cancellation refunds.'),
  ('PC', 'PAYMENT_CORRECTION', 'Payment Correction', 'transactions', 'erp', 'universal_sequence', 'active', 0, 0, NULL, 'MCPC', 'Void, adjustment, and reversal corrections.'),
  ('TX', 'PAYMENT_TRANSACTION', 'Payment Transaction', 'transactions', 'erp', 'universal_sequence', 'active', 0, 0, NULL, 'TXN', 'Atomic payment transaction identifier replacing Date.now() IDs.'),
  ('AT', 'APPOINTMENT', 'Appointment', 'appointments', 'appointments', 'universal_sequence', 'active', 0, 0, NULL, 'MAP', 'Appointments. Daily queue token T-001 remains frozen.'),
  ('GR', 'GRIEVANCE', 'Grievance', 'csc_grievances', 'csc', 'universal_sequence', 'active', 0, 0, NULL, 'GRV', 'Grievance tracking records.'),
  ('FD', 'FEEDBACK', 'Feedback', 'feedbacks', 'erp', 'universal_sequence', 'active', 0, 0, NULL, 'FB', 'Feedback records (FB is legacy).'),
  ('RA', 'REASSIGNMENT_REQUEST', 'Reassignment Request', 'reassignment_requests', 'erp', 'universal_sequence', 'active', 0, 0, NULL, NULL, 'Application reassignment workflow requests.'),
  ('CN', 'CANCELLATION_REQUEST', 'Cancellation Request', 'cancellation_requests', 'erp', 'universal_sequence', 'active', 0, 0, NULL, NULL, 'Application cancellation workflow requests.'),
  ('AN', 'ANNAPURNA_CASE', 'Annapurna Case', 'annapurna_cases', 'annapurna', 'universal_sequence', 'active', 0, 0, NULL, 'ANN', 'Annapurna Yatra case records.'),
  ('CO', 'CSC_ORDER', 'CSC Order', 'csc_orders', 'csc', 'universal_sequence', 'active', 0, 0, NULL, 'CSC', 'CSC service orders.'),
  ('PO', 'PVC_ORDER', 'PVC Order', 'pvc_orders', 'csc', 'universal_sequence', 'active', 0, 0, NULL, 'PVC', 'PVC card printing orders.'),
  ('CR', 'CSC_RECEIPT', 'CSC Receipt', 'csc_receipts', 'csc', 'universal_sequence', 'active', 0, 1, NULL, 'CSCRCP', 'Gapless CSC order/PVC payment receipts.'),
  ('RV', 'VOUCHER_RECEIPT', 'Receipt Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Receipt Voucher (cutover FY 2027-28).'),
  ('PV', 'VOUCHER_PAYMENT', 'Payment Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Payment Voucher (cutover FY 2027-28).'),
  ('JV', 'VOUCHER_JOURNAL', 'Journal Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Journal Voucher (cutover FY 2027-28).'),
  ('CV', 'VOUCHER_CONTRA', 'Contra Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Contra Voucher (cutover FY 2027-28).'),
  ('SV', 'VOUCHER_SALES', 'Sales Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Sales Voucher (cutover FY 2027-28).'),
  ('PU', 'VOUCHER_PURCHASE', 'Purchase Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Purchase Voucher (cutover FY 2027-28).'),
  ('EV', 'VOUCHER_EXPENSE', 'Expense Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Expense Voucher (cutover FY 2027-28).'),
  ('PR', 'VOUCHER_PAYROLL', 'Payroll Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Payroll Voucher (cutover FY 2027-28).'),
  ('DP', 'VOUCHER_DEPRECIATION', 'Depreciation Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Depreciation Voucher (cutover FY 2027-28).'),
  ('FX', 'VOUCHER_FX_REVALUATION', 'FX Revaluation Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless FX Revaluation Voucher (cutover FY 2027-28).'),
  ('CL', 'VOUCHER_CLOSING', 'Closing Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Closing Voucher (cutover FY 2027-28).'),
  ('RX', 'VOUCHER_REVERSAL', 'Reversal Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Reversal Voucher (cutover FY 2027-28).'),
  ('OP', 'VOUCHER_OPENING', 'Opening Voucher', 'fin_journal_vouchers', 'finance', 'universal_sequence', 'active', 0, 1, '2027-04-01', NULL, 'Gapless Opening Voucher (cutover FY 2027-28).')
ON DUPLICATE KEY UPDATE
  `status` = VALUES(`status`),
  `gapless` = VALUES(`gapless`),
  `cutover_date` = VALUES(`cutover_date`),
  `notes` = VALUES(`notes`),
  `updated_at` = CURRENT_TIMESTAMP;

-- Seed RESERVED forever (root namespace MC only)
INSERT INTO `ref_prefix_registry`
  (`prefix`, `record_type`, `entity_name`, `table_name`, `module_name`, `generator_type`, `status`, `use_new_reference`, `gapless`, `cutover_date`, `notes`)
VALUES
  ('MC', 'RESERVED_MC', 'Root Namespace MC', NULL, 'system', 'external_frozen', 'reserved', 0, 0, NULL, 'Reserved forever as universal reference root prefix.')
ON DUPLICATE KEY UPDATE `updated_at` = `updated_at`;

-- Seed LEGACY prefixes (documented, untouched, never reused by new modules)
INSERT INTO `ref_prefix_registry`
  (`prefix`, `record_type`, `entity_name`, `table_name`, `module_name`, `generator_type`, `status`, `use_new_reference`, `gapless`, `cutover_date`, `notes`)
VALUES
  ('MCC', 'LEGACY_MCC', 'Legacy Customer ID', 'customers', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy customer ID chain.'),
  ('MCA', 'LEGACY_MCA', 'Legacy Application No', 'erp_applications', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy application series.'),
  ('MCR', 'LEGACY_MCR', 'Legacy Receipt / Customer Ref', 'transactions', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy receipt / customer reference chain.'),
  ('MCI', 'LEGACY_MCI', 'Legacy Invoice No', 'transactions', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy invoice series.'),
  ('MAP', 'LEGACY_MAP', 'Legacy Appointment ID', 'appointments', 'appointments', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy appointment series.'),
  ('MCRF', 'LEGACY_MCRF', 'Legacy Refund ID', 'erp_refunds', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy refund series.'),
  ('MCPC', 'LEGACY_MCPC', 'Legacy Payment Correction ID', 'transactions', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy payment correction series.'),
  ('MCD', 'LEGACY_MCD', 'Legacy Delivery ID', 'application_deliveries', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy delivery series.'),
  ('MCS', 'LEGACY_MCS', 'Legacy Service Code', 'services', 'erp', 'legacy_master_code', 'legacy', 0, 0, NULL, 'Frozen service catalog generator.'),
  ('ANN', 'LEGACY_ANN', 'Legacy Annapurna Case', 'annapurna_cases', 'annapurna', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy Annapurna case series.'),
  ('CSC', 'LEGACY_CSC', 'Legacy CSC Order/Customer', 'csc_orders', 'csc', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy CSC series.'),
  ('PVC', 'LEGACY_PVC', 'Legacy PVC Order', 'pvc_orders', 'csc', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy PVC order series.'),
  ('EXP', 'LEGACY_EXP', 'Legacy Expense', 'expenses', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy expense series.'),
  ('INC', 'LEGACY_INC', 'Legacy Income', 'income', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy income series.'),
  ('TXN', 'LEGACY_TXN', 'Legacy Transaction ID', 'transactions', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy transaction prefix.'),
  ('CAT', 'LEGACY_CAT', 'Legacy Category Code', 'service_categories', 'erp', 'legacy_master_code', 'legacy', 0, 0, NULL, 'Frozen catalog category code.'),
  ('SUB', 'LEGACY_SUB', 'Legacy Subcategory Code', 'service_categories', 'erp', 'legacy_master_code', 'legacy', 0, 0, NULL, 'Frozen catalog subcategory code.'),
  ('WSHP', 'LEGACY_WSHP', 'Legacy Wholesale Shop Code', NULL, 'csc', 'legacy_master_code', 'legacy', 0, 0, NULL, 'Frozen legacy wholesale shop code.'),
  ('GRV', 'LEGACY_GRV', 'Legacy Grievance ID', 'csc_grievances', 'csc', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Frozen legacy grievance series.'),
  ('SRV', 'LEGACY_SRV', 'Legacy Service Catalog Code', 'services', 'erp', 'legacy_master_code', 'legacy', 0, 0, NULL, 'Frozen catalog service code.'),
  ('FB', 'LEGACY_FB', 'Legacy Feedback Prefix', 'feedbacks', 'erp', 'legacy_fy_sequence', 'legacy', 0, 0, NULL, 'Legacy prefix; Feedback uses FD.'),
  ('REF', 'LEGACY_REF', 'Legacy Referral Code', 'customers', 'erp', 'legacy_master_code', 'legacy', 0, 0, NULL, 'Frozen customer referral code chain.')
ON DUPLICATE KEY UPDATE `status` = 'legacy', `updated_at` = CURRENT_TIMESTAMP;

-- Safely add nullable reference_no + UNIQUE index on existing business-record tables
DROP PROCEDURE IF EXISTS `sp_mun_add_ref_column_012`;
DELIMITER $$
CREATE PROCEDURE `sp_mun_add_ref_column_012`(IN p_table VARCHAR(64), IN p_index VARCHAR(64))
BEGIN
  DECLARE v_table_exists INT DEFAULT 0;
  DECLARE v_col_exists INT DEFAULT 0;
  DECLARE v_idx_exists INT DEFAULT 0;

  SELECT COUNT(*) INTO v_table_exists
    FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table;

  IF v_table_exists > 0 THEN
    SELECT COUNT(*) INTO v_col_exists
      FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = 'reference_no';

    IF v_col_exists = 0 THEN
      SET @ddl = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `reference_no` VARCHAR(32) NULL, ADD COLUMN `ref_fy` VARCHAR(16) NULL, ADD COLUMN `ref_created_at_ist` VARCHAR(40) NULL');
      PREPARE stmt FROM @ddl;
      EXECUTE stmt;
      DEALLOCATE PREPARE stmt;
    END IF;

    SELECT COUNT(*) INTO v_idx_exists
      FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND INDEX_NAME = p_index;

    IF v_idx_exists = 0 THEN
      SET @ddl_idx = CONCAT('CREATE UNIQUE INDEX `', p_index, '` ON `', p_table, '` (`reference_no`)');
      PREPARE stmt_idx FROM @ddl_idx;
      EXECUTE stmt_idx;
      DEALLOCATE PREPARE stmt_idx;
    END IF;
  END IF;
END$$
DELIMITER ;

CALL `sp_mun_add_ref_column_012`('customers', 'uq_customers_reference_no');
CALL `sp_mun_add_ref_column_012`('erp_applications', 'uq_erp_applications_reference_no');
CALL `sp_mun_add_ref_column_012`('applications', 'uq_applications_reference_no');
CALL `sp_mun_add_ref_column_012`('transactions', 'uq_transactions_reference_no');
CALL `sp_mun_add_ref_column_012`('erp_refunds', 'uq_erp_refunds_reference_no');
CALL `sp_mun_add_ref_column_012`('reassignment_requests', 'uq_reassignment_requests_reference_no');
CALL `sp_mun_add_ref_column_012`('cancellation_requests', 'uq_cancellation_requests_reference_no');
CALL `sp_mun_add_ref_column_012`('application_deliveries', 'uq_application_deliveries_reference_no');
CALL `sp_mun_add_ref_column_012`('fin_journal_vouchers', 'uq_fin_journal_vouchers_reference_no');
CALL `sp_mun_add_ref_column_012`('appointments', 'uq_appointments_reference_no');
CALL `sp_mun_add_ref_column_012`('csc_grievances', 'uq_csc_grievances_reference_no');
CALL `sp_mun_add_ref_column_012`('feedbacks', 'uq_feedbacks_reference_no');
CALL `sp_mun_add_ref_column_012`('annapurna_cases', 'uq_annapurna_cases_reference_no');
CALL `sp_mun_add_ref_column_012`('csc_orders', 'uq_csc_orders_reference_no');
CALL `sp_mun_add_ref_column_012`('pvc_orders', 'uq_pvc_orders_reference_no');

DROP PROCEDURE IF EXISTS `sp_mun_add_ref_column_012`;
