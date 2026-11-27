const FINANCIAL_SCHEMA_VERSION = 8;

function migrateFinancialDatabase(database, options = {}) {
  database.pragma("foreign_keys = ON");
  const migrate = database.transaction(() => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS financial_schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS financial_units (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo', active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS professionals (
        id TEXT PRIMARY KEY, external_name TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS unit_professionals (
        unit_id TEXT NOT NULL REFERENCES financial_units(id), professional_id TEXT NOT NULL REFERENCES professionals(id),
        valid_from TEXT NOT NULL, valid_to TEXT, active INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (unit_id, professional_id, valid_from)
      );
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, phone_e164 TEXT, email TEXT, active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS services (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, duration_minutes INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS service_price_versions (
        id TEXT PRIMARY KEY, service_id TEXT NOT NULL REFERENCES services(id), unit_id TEXT NOT NULL REFERENCES financial_units(id),
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0), valid_from TEXT NOT NULL, valid_to TEXT, created_by TEXT,
        UNIQUE (service_id, unit_id, valid_from)
      );
      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, unit_of_measure TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS product_price_versions (
        id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), unit_id TEXT NOT NULL REFERENCES financial_units(id),
        cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0), sale_price_cents INTEGER NOT NULL CHECK (sale_price_cents >= 0),
        valid_from TEXT NOT NULL, valid_to TEXT, UNIQUE (product_id, unit_id, valid_from)
      );
      CREATE TABLE IF NOT EXISTS inventory_locations (
        id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES financial_units(id), name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        UNIQUE (unit_id, name)
      );
      CREATE TABLE IF NOT EXISTS attendances (
        id TEXT PRIMARY KEY, appointment_id TEXT UNIQUE, customer_id TEXT REFERENCES customers(id), unit_id TEXT NOT NULL REFERENCES financial_units(id),
        professional_id TEXT NOT NULL REFERENCES professionals(id), source TEXT NOT NULL CHECK (source IN ('APPOINTMENT','WALK_IN')),
        status TEXT NOT NULL CHECK (status IN ('OPEN','COMPLETED','CANCELED','NO_SHOW')),
        opened_at TEXT NOT NULL, completed_at TEXT, canceled_at TEXT, subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
        discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0), total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attendance_items (
        id TEXT PRIMARY KEY, attendance_id TEXT NOT NULL REFERENCES attendances(id), item_type TEXT NOT NULL CHECK (item_type IN ('SERVICE','PRODUCT')),
        service_id TEXT REFERENCES services(id), product_id TEXT REFERENCES products(id), description_snapshot TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0), unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
        gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0), discount_cents INTEGER NOT NULL CHECK (discount_cents >= 0),
        net_cents INTEGER NOT NULL CHECK (net_cents >= 0), commission_base_cents INTEGER NOT NULL CHECK (commission_base_cents >= 0), cost_cents_snapshot INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents_snapshot >= 0),
        CHECK ((item_type = 'SERVICE' AND service_id IS NOT NULL AND product_id IS NULL) OR (item_type = 'PRODUCT' AND product_id IS NOT NULL AND service_id IS NULL))
      );
      CREATE TABLE IF NOT EXISTS receivables (
        id TEXT PRIMARY KEY, attendance_id TEXT NOT NULL UNIQUE REFERENCES attendances(id), customer_id TEXT REFERENCES customers(id), unit_id TEXT NOT NULL REFERENCES financial_units(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), due_at TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('OPEN','PARTIALLY_PAID','PAID','CANCELED','WRITTEN_OFF'))
      );
      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY, receivable_id TEXT NOT NULL REFERENCES receivables(id), method TEXT NOT NULL CHECK (method IN ('PIX','CASH','CREDIT_CARD','DEBIT_CARD')),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), status TEXT NOT NULL CHECK (status IN ('PENDING','AUTHORIZED','CONFIRMED','SETTLED','FAILED','UNKNOWN','REFUNDED','PARTIALLY_REFUNDED','CHARGEBACK','CANCELED')),
        simulation_mode INTEGER NOT NULL DEFAULT 1 CHECK (simulation_mode IN (0,1)), manual_reason TEXT, received_at TEXT, created_by TEXT
      );
      CREATE TABLE IF NOT EXISTS payment_allocations (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(id), attendance_item_id TEXT NOT NULL REFERENCES attendance_items(id), amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), UNIQUE (payment_id, attendance_item_id)
      );
      CREATE TABLE IF NOT EXISTS provider_transactions (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(id), provider_key TEXT NOT NULL, external_id TEXT, operation TEXT NOT NULL,
        status TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0), net_cents INTEGER NOT NULL CHECK (net_cents >= 0),
        authorized_at TEXT, confirmed_at TEXT, settled_at TEXT, UNIQUE (provider_key, external_id)
      );
      CREATE TABLE IF NOT EXISTS payment_events (
        id TEXT PRIMARY KEY, provider_transaction_id TEXT NOT NULL REFERENCES provider_transactions(id), provider_event_id TEXT NOT NULL, event_type TEXT NOT NULL,
        occurred_at TEXT, payload_hash TEXT NOT NULL, processed_at TEXT, UNIQUE (provider_transaction_id, provider_event_id)
      );
      CREATE TABLE IF NOT EXISTS refunds (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(id), provider_transaction_id TEXT REFERENCES provider_transactions(id), amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), status TEXT NOT NULL, reason TEXT NOT NULL, requested_by TEXT NOT NULL, completed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS payment_idempotency_keys (
        key TEXT PRIMARY KEY, operation TEXT NOT NULL, request_hash TEXT NOT NULL, response_reference TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS commission_rules (
        id TEXT PRIMARY KEY, professional_id TEXT NOT NULL REFERENCES professionals(id), unit_id TEXT NOT NULL REFERENCES financial_units(id), item_type TEXT NOT NULL CHECK (item_type IN ('SERVICE','PRODUCT')),
        basis TEXT NOT NULL CHECK (basis IN ('NET_SERVICE','NET_PRODUCT','FIXED_ITEM')), rate_bps INTEGER CHECK (rate_bps >= 0 AND rate_bps <= 10000), fixed_cents INTEGER CHECK (fixed_cents IS NULL OR fixed_cents >= 0), valid_from TEXT NOT NULL, valid_to TEXT, version INTEGER NOT NULL, approved_by TEXT NOT NULL,
        CHECK ((basis = 'FIXED_ITEM' AND fixed_cents IS NOT NULL AND rate_bps IS NULL) OR (basis <> 'FIXED_ITEM' AND rate_bps IS NOT NULL AND fixed_cents IS NULL))
      );
      CREATE TABLE IF NOT EXISTS commission_periods (
        id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES financial_units(id), starts_on TEXT NOT NULL, ends_on TEXT NOT NULL, frequency TEXT NOT NULL CHECK (frequency IN ('DAILY','WEEKLY','BIWEEKLY','MONTHLY')), status TEXT NOT NULL, closed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS commission_entries (
        id TEXT PRIMARY KEY, attendance_item_id TEXT NOT NULL REFERENCES attendance_items(id), professional_id TEXT NOT NULL REFERENCES professionals(id), rule_id TEXT NOT NULL REFERENCES commission_rules(id),
        basis_cents INTEGER NOT NULL CHECK (basis_cents >= 0), amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), status TEXT NOT NULL CHECK (status IN ('GENERATED','PENDING','PAID','REVERSED','MANUAL_SETTLEMENT_REQUIRED')),
        period_id TEXT REFERENCES commission_periods(id), generated_at TEXT NOT NULL, paid_at TEXT, reversed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS commission_payouts (
        id TEXT PRIMARY KEY, period_id TEXT NOT NULL REFERENCES commission_periods(id), professional_id TEXT NOT NULL REFERENCES professionals(id), amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), paid_at TEXT NOT NULL, payment_reference TEXT
      );
      CREATE TABLE IF NOT EXISTS commission_adjustments (
        id TEXT PRIMARY KEY, commission_entry_id TEXT NOT NULL REFERENCES commission_entries(id), amount_cents INTEGER NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cash_registers (
        id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES financial_units(id), name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, UNIQUE (unit_id, name)
      );
      CREATE TABLE IF NOT EXISTS cash_sessions (
        id TEXT PRIMARY KEY, register_id TEXT NOT NULL REFERENCES cash_registers(id), opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, opening_balance_cents INTEGER NOT NULL CHECK (opening_balance_cents >= 0), status TEXT NOT NULL CHECK (status IN ('OPEN','CLOSED')), closed_by TEXT, closed_at TEXT, counted_balance_cents INTEGER, difference_cents INTEGER
      );
      CREATE TABLE IF NOT EXISTS cash_movements (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES cash_sessions(id), type TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), payment_id TEXT REFERENCES payments(id), reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cash_reconciliations (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE REFERENCES cash_sessions(id), expected_cents INTEGER NOT NULL, counted_cents INTEGER NOT NULL, difference_cents INTEGER NOT NULL, notes TEXT, confirmed_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS expense_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS payables (
        id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES financial_units(id), category_id TEXT NOT NULL REFERENCES expense_categories(id), description TEXT NOT NULL, supplier_snapshot TEXT, amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), due_on TEXT NOT NULL, competence_on TEXT NOT NULL, recurrence_rule TEXT, status TEXT NOT NULL, created_by TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payable_installments (
        id TEXT PRIMARY KEY, payable_id TEXT NOT NULL REFERENCES payables(id), sequence INTEGER NOT NULL, due_on TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), status TEXT NOT NULL, UNIQUE (payable_id, sequence)
      );
      CREATE TABLE IF NOT EXISTS expense_payments (
        id TEXT PRIMARY KEY, installment_id TEXT NOT NULL REFERENCES payable_installments(id), method TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), paid_at TEXT NOT NULL, cash_movement_id TEXT REFERENCES cash_movements(id), provider_transaction_id TEXT REFERENCES provider_transactions(id), created_by TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inventory_balances (
        product_id TEXT NOT NULL REFERENCES products(id), location_id TEXT NOT NULL REFERENCES inventory_locations(id), quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0), reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0), minimum_quantity INTEGER NOT NULL DEFAULT 0 CHECK (minimum_quantity >= 0), version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (product_id, location_id)
      );
      CREATE TABLE IF NOT EXISTS inventory_movements (
        id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), location_id TEXT NOT NULL REFERENCES inventory_locations(id), type TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0), unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0), attendance_item_id TEXT REFERENCES attendance_items(id), reference_id TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inventory_cost_layers (
        id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), location_id TEXT NOT NULL REFERENCES inventory_locations(id), quantity_remaining INTEGER NOT NULL CHECK (quantity_remaining >= 0), unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0)
      );
      CREATE TABLE IF NOT EXISTS stock_adjustments (id TEXT PRIMARY KEY, location_id TEXT NOT NULL REFERENCES inventory_locations(id), reason TEXT NOT NULL, approved_by TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS financial_audit_events (
        id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE, actor_id TEXT NOT NULL, actor_role TEXT NOT NULL, unit_id TEXT REFERENCES financial_units(id), action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, before_hash TEXT, after_hash TEXT, reason TEXT, correlation_id TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS financial_outbox (
        id TEXT PRIMARY KEY, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL, event_type TEXT NOT NULL, payload_json TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT
      );
      CREATE TABLE IF NOT EXISTS financial_locks (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (entity_type, entity_id));
    `);
    if (options.failAfterSchema) throw new Error("financial migration test failure");
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(1, new Date().toISOString());
    const itemColumns = new Set(database.pragma("table_info(attendance_items)").map((column) => column.name));
    if (!itemColumns.has("commission_rule_snapshot_json")) database.exec("ALTER TABLE attendance_items ADD COLUMN commission_rule_snapshot_json TEXT");
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(2, new Date().toISOString());
    const idempotencyColumns = new Set(database.pragma("table_info(payment_idempotency_keys)").map((column) => column.name));
    if (!idempotencyColumns.has("actor_id")) database.exec("ALTER TABLE payment_idempotency_keys ADD COLUMN actor_id TEXT");
    if (!idempotencyColumns.has("unit_id")) database.exec("ALTER TABLE payment_idempotency_keys ADD COLUMN unit_id TEXT");
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(3, new Date().toISOString());
    const commissionColumns = new Set(database.pragma("table_info(commission_entries)").map((column) => column.name));
    if (!commissionColumns.has("payment_id")) database.exec("ALTER TABLE commission_entries ADD COLUMN payment_id TEXT REFERENCES payments(id)");
    if (!commissionColumns.has("payment_allocation_id")) database.exec("ALTER TABLE commission_entries ADD COLUMN payment_allocation_id TEXT REFERENCES payment_allocations(id)");
    if (!commissionColumns.has("rule_snapshot_json")) database.exec("ALTER TABLE commission_entries ADD COLUMN rule_snapshot_json TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS commission_entries_allocation ON commission_entries(payment_allocation_id) WHERE payment_allocation_id IS NOT NULL");
    const adjustmentColumns = new Set(database.pragma("table_info(commission_adjustments)").map((column) => column.name));
    if (!adjustmentColumns.has("resolved_by")) database.exec("ALTER TABLE commission_adjustments ADD COLUMN resolved_by TEXT");
    if (!adjustmentColumns.has("resolved_at")) database.exec("ALTER TABLE commission_adjustments ADD COLUMN resolved_at TEXT");
    if (!adjustmentColumns.has("source_type")) database.exec("ALTER TABLE commission_adjustments ADD COLUMN source_type TEXT");
    if (!adjustmentColumns.has("source_id")) database.exec("ALTER TABLE commission_adjustments ADD COLUMN source_id TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS commission_adjustments_source ON commission_adjustments(source_type, source_id) WHERE source_type IS NOT NULL AND source_id IS NOT NULL");
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(4, new Date().toISOString());
    const movementColumns = new Set(database.pragma("table_info(cash_movements)").map((column) => column.name));
    if (!movementColumns.has("origin_type")) database.exec("ALTER TABLE cash_movements ADD COLUMN origin_type TEXT");
    if (!movementColumns.has("origin_id")) database.exec("ALTER TABLE cash_movements ADD COLUMN origin_id TEXT");
    if (!movementColumns.has("idempotency_key")) database.exec("ALTER TABLE cash_movements ADD COLUMN idempotency_key TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS cash_movements_origin ON cash_movements(origin_type, origin_id) WHERE origin_type IS NOT NULL AND origin_id IS NOT NULL");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS cash_movements_idempotency ON cash_movements(idempotency_key) WHERE idempotency_key IS NOT NULL");
    const expenseColumns = new Set(database.pragma("table_info(expense_payments)").map((column) => column.name));
    if (!expenseColumns.has("idempotency_key")) database.exec("ALTER TABLE expense_payments ADD COLUMN idempotency_key TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS expense_payments_idempotency ON expense_payments(idempotency_key) WHERE idempotency_key IS NOT NULL");
    const payoutColumns = new Set(database.pragma("table_info(commission_payouts)").map((column) => column.name));
    if (!payoutColumns.has("method")) database.exec("ALTER TABLE commission_payouts ADD COLUMN method TEXT NOT NULL DEFAULT 'MANUAL'");
    if (!payoutColumns.has("unit_id")) database.exec("ALTER TABLE commission_payouts ADD COLUMN unit_id TEXT REFERENCES financial_units(id)");
    if (!payoutColumns.has("created_by")) database.exec("ALTER TABLE commission_payouts ADD COLUMN created_by TEXT");
    database.exec(`
      CREATE TABLE IF NOT EXISTS cash_operator_permissions (
        unit_id TEXT NOT NULL REFERENCES financial_units(id),
        professional_id TEXT NOT NULL REFERENCES professionals(id),
        can_open INTEGER NOT NULL DEFAULT 0,
        can_close INTEGER NOT NULL DEFAULT 0,
        can_operate INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (unit_id, professional_id)
      );
    `);
    const payableColumns = new Set(database.pragma("table_info(payables)").map((column) => column.name));
    if (!payableColumns.has("recurrence_key")) database.exec("ALTER TABLE payables ADD COLUMN recurrence_key TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS payables_recurrence ON payables(recurrence_key) WHERE recurrence_key IS NOT NULL");
    const refundColumns = new Set(database.pragma("table_info(refunds)").map((column) => column.name));
    if (!refundColumns.has("idempotency_key")) database.exec("ALTER TABLE refunds ADD COLUMN idempotency_key TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS refunds_idempotency ON refunds(idempotency_key) WHERE idempotency_key IS NOT NULL");
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(5, new Date().toISOString());
    const productColumns = new Set(database.pragma("table_info(products)").map((column) => column.name));
    if (!productColumns.has("description")) database.exec("ALTER TABLE products ADD COLUMN description TEXT");
    if (!productColumns.has("category")) database.exec("ALTER TABLE products ADD COLUMN category TEXT");
    if (!productColumns.has("barcode")) database.exec("ALTER TABLE products ADD COLUMN barcode TEXT");
    const balanceColumns = new Set(database.pragma("table_info(inventory_balances)").map((column) => column.name));
    if (!balanceColumns.has("average_cost_cents")) database.exec("ALTER TABLE inventory_balances ADD COLUMN average_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (average_cost_cents >= 0)");
    const inventoryColumns = new Set(database.pragma("table_info(inventory_movements)").map((column) => column.name));
    if (!inventoryColumns.has("reason")) database.exec("ALTER TABLE inventory_movements ADD COLUMN reason TEXT");
    if (!inventoryColumns.has("idempotency_key")) database.exec("ALTER TABLE inventory_movements ADD COLUMN idempotency_key TEXT");
    if (!inventoryColumns.has("origin_type")) database.exec("ALTER TABLE inventory_movements ADD COLUMN origin_type TEXT");
    if (!inventoryColumns.has("origin_id")) database.exec("ALTER TABLE inventory_movements ADD COLUMN origin_id TEXT");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS inventory_movements_idempotency ON inventory_movements(idempotency_key) WHERE idempotency_key IS NOT NULL");
    const providerColumns = new Set(database.pragma("table_info(provider_transactions)").map((column) => column.name));
    const paymentColumns = new Set(database.pragma("table_info(payments)").map((column) => column.name));
    if (!paymentColumns.has("idempotency_key")) database.exec("ALTER TABLE payments ADD COLUMN idempotency_key TEXT");
    if (!providerColumns.has("created_at")) database.exec("ALTER TABLE provider_transactions ADD COLUMN created_at TEXT");
    database.exec("UPDATE provider_transactions SET created_at = COALESCE(created_at, confirmed_at, authorized_at, datetime('now')) WHERE created_at IS NULL");
    database.exec(`
      CREATE TABLE IF NOT EXISTS inventory_purchases (
        id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES financial_units(id), supplier_snapshot TEXT,
        document_reference TEXT, total_cents INTEGER NOT NULL CHECK (total_cents >= 0), payable_id TEXT REFERENCES payables(id),
        status TEXT NOT NULL CHECK (status IN ('CONFIRMED','CANCELED')), created_by TEXT NOT NULL, created_at TEXT NOT NULL,
        idempotency_key TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS purchase_operator_permissions (
        unit_id TEXT NOT NULL REFERENCES financial_units(id), professional_id TEXT NOT NULL REFERENCES professionals(id),
        can_purchase INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (unit_id, professional_id)
      );
      CREATE TABLE IF NOT EXISTS professional_discount_limits (
        professional_id TEXT NOT NULL REFERENCES professionals(id), unit_id TEXT NOT NULL REFERENCES financial_units(id),
        max_percent REAL NOT NULL CHECK (max_percent >= 0 AND max_percent <= 100), updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (professional_id, unit_id)
      );
      CREATE TABLE IF NOT EXISTS payable_renegotiations (
        id TEXT PRIMARY KEY, payable_id TEXT NOT NULL REFERENCES payables(id), reason TEXT NOT NULL,
        original_json TEXT NOT NULL, new_json TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inventory_purchase_items (
        id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL REFERENCES inventory_purchases(id), product_id TEXT NOT NULL REFERENCES products(id),
        quantity INTEGER NOT NULL CHECK (quantity > 0), unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0), movement_id TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS inventory_transfer_links (
        id TEXT PRIMARY KEY, source_unit_id TEXT NOT NULL REFERENCES financial_units(id), destination_unit_id TEXT NOT NULL REFERENCES financial_units(id),
        product_id TEXT NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK (quantity > 0), unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
        reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, idempotency_key TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS payment_provider_configs (
        provider_key TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK (mode = 'SIMULATED'), enabled INTEGER NOT NULL DEFAULT 1,
        settings_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payment_reconciliation_records (
        id TEXT PRIMARY KEY, provider_transaction_id TEXT NOT NULL UNIQUE REFERENCES provider_transactions(id), status TEXT NOT NULL,
        difference_cents INTEGER NOT NULL DEFAULT 0, notes TEXT, resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payment_refund_operations (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(id), provider_transaction_id TEXT REFERENCES provider_transactions(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), status TEXT NOT NULL, reason TEXT NOT NULL, requested_by TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payment_chargebacks (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(id), provider_transaction_id TEXT NOT NULL REFERENCES provider_transactions(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), status TEXT NOT NULL, reason TEXT NOT NULL,
        requested_at TEXT NOT NULL, resolved_at TEXT, resolved_by TEXT, resolution TEXT, notes TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS payment_provider_external ON provider_transactions(provider_key, external_id);
    `);
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(7, new Date().toISOString());
    const expirationPaymentColumns = new Set(database.pragma("table_info(payments)").map((column) => column.name));
    if (!expirationPaymentColumns.has("expired_at")) database.exec("ALTER TABLE payments ADD COLUMN expired_at TEXT");
    const expirationProviderColumns = new Set(database.pragma("table_info(provider_transactions)").map((column) => column.name));
    if (!expirationProviderColumns.has("expires_at")) database.exec("ALTER TABLE provider_transactions ADD COLUMN expires_at TEXT");
    database.exec("CREATE INDEX IF NOT EXISTS provider_transactions_expiration ON provider_transactions(operation, status, expires_at)");
    database.prepare("INSERT OR IGNORE INTO financial_schema_migrations (version, applied_at) VALUES (?, ?)").run(8, new Date().toISOString());
  });
  migrate();
}

module.exports = { FINANCIAL_SCHEMA_VERSION, migrateFinancialDatabase };
