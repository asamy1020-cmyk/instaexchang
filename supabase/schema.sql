-- Supabase PostgreSQL schema v3 for InstaCash

CREATE TABLE IF NOT EXISTS public.platform_config (
    id integer PRIMARY KEY DEFAULT 1,
    site_open boolean NOT NULL DEFAULT true,
    work_hours text NOT NULL DEFAULT 'من 8 صباحا إلى 12 ليلا',
    vodafone_wallet text NOT NULL DEFAULT '01068571314',
    etisalat_wallet text NOT NULL DEFAULT '01068571314',
    orange_wallet text NOT NULL DEFAULT '01068571314',
    instapay_ipa text NOT NULL DEFAULT 'ahmedsamy286@instapay',
    whatsapp_number text NOT NULL DEFAULT '201068571314',
    per_mille_cash_to_insta integer NOT NULL DEFAULT 20,
    per_mille_insta_to_cash integer NOT NULL DEFAULT 20,
    min_amount numeric(12,2) NOT NULL DEFAULT 1000,
    max_amount numeric(12,2) NOT NULL DEFAULT 60000,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT platform_config_min_max_check CHECK (min_amount >= 100 AND max_amount >= min_amount),
    CONSTRAINT platform_config_per_mille_check CHECK (per_mille_cash_to_insta >= 0 AND per_mille_cash_to_insta <= 200 AND per_mille_insta_to_cash >= 0 AND per_mille_insta_to_cash <= 200)
);

INSERT INTO public.platform_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.payment_methods (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    method_key text NOT NULL UNIQUE CHECK (method_key ~ '^[a-z0-9_-]{2,40}$'),
    label text NOT NULL CHECK (char_length(trim(label)) >= 2),
    kind text NOT NULL DEFAULT 'wallet' CHECK (kind IN ('wallet', 'instapay')),
    is_active boolean NOT NULL DEFAULT true,
    sort_order integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Multiple InstaPay/IPA methods are allowed; each behaves like any other selectable method
ALTER TABLE public.payment_methods DROP CONSTRAINT IF EXISTS payment_methods_kind_key;
DROP INDEX IF EXISTS public.payment_methods_single_instapay_idx;

INSERT INTO public.payment_methods (method_key, label, kind, is_active, sort_order)
VALUES
    ('vodafone', 'فودافون كاش', 'wallet', true, 10),
    ('etisalat', 'اتصالات كاش', 'wallet', true, 20),
    ('orange', 'أورنج كاش', 'wallet', true, 30),
    ('instapay', 'إنستاباي (InstaPay)', 'instapay', true, 100)
ON CONFLICT (method_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.wallet_pools (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider text NOT NULL,
    account_value text NOT NULL,
    daily_limit numeric(12,2) NOT NULL DEFAULT 60000,
    used_today numeric(12,2) NOT NULL DEFAULT 0,
    reset_date date NOT NULL DEFAULT (CURRENT_DATE AT TIME ZONE 'Africa/Cairo'),
    is_active boolean NOT NULL DEFAULT true,
    account_type text NOT NULL DEFAULT 'receive' CHECK (account_type IN ('receive', 'send', 'both')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT wallet_pools_limit_check CHECK (daily_limit >= 0 AND used_today >= 0)
);

-- Safe upgrade for previously hardcoded provider lists: allow any method from payment_methods
ALTER TABLE public.wallet_pools DROP CONSTRAINT IF EXISTS wallet_pools_provider_check;

-- Safe upgrade for existing wallet_pools tables: add account_type with constraint
ALTER TABLE public.wallet_pools ADD COLUMN IF NOT EXISTS account_type text NOT NULL DEFAULT 'receive';
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'wallet_pools_account_type_check'
    ) THEN
        ALTER TABLE public.wallet_pools
            ADD CONSTRAINT wallet_pools_account_type_check CHECK (account_type IN ('receive', 'send', 'both'));
    END IF;
END $$;

INSERT INTO public.wallet_pools (provider, account_value, daily_limit, used_today, is_active)
SELECT v.provider, v.account_value, 60000, 0, true
FROM (VALUES
    ('vodafone', '01068571314'),
    ('etisalat', '01068571314'),
    ('orange', '01068571314'),
    ('instapay', 'ahmedsamy286@instapay')
) AS v(provider, account_value)
WHERE NOT EXISTS (SELECT 1 FROM public.wallet_pools);

CREATE TABLE IF NOT EXISTS public.exchange_orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_code text UNIQUE NOT NULL,
    order_secret text NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text || random()::text),
    direction text NOT NULL CHECK (direction IN ('cash_to_instapay', 'instapay_to_cash')),
    wallet_provider text NOT NULL,
    send_method text NOT NULL,
    receive_method text NOT NULL,
    send_amount numeric(12,2) NOT NULL CHECK (send_amount > 0),
    receive_amount numeric(12,2) NOT NULL CHECK (receive_amount > 0),
    target_account text NOT NULL,
    sender_account text NOT NULL,
    receiver_account text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rejected')),
    admin_note text,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Safe upgrade for previously hardcoded provider lists
ALTER TABLE public.exchange_orders DROP CONSTRAINT IF EXISTS exchange_orders_wallet_provider_check;

-- Safe upgrades for existing deployments
ALTER TABLE public.exchange_orders ADD COLUMN IF NOT EXISTS order_secret text;
ALTER TABLE public.exchange_orders ADD COLUMN IF NOT EXISTS destination_provider text;
UPDATE public.exchange_orders SET order_secret = md5(random()::text || clock_timestamp()::text || id::text) WHERE order_secret IS NULL OR order_secret = '';
ALTER TABLE public.exchange_orders ALTER COLUMN order_secret SET DEFAULT md5(random()::text || clock_timestamp()::text || random()::text);
ALTER TABLE public.exchange_orders ALTER COLUMN order_secret SET NOT NULL;

ALTER TABLE public.platform_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deny_anon_config" ON public.platform_config;
DROP POLICY IF EXISTS "deny_anon_methods" ON public.payment_methods;
DROP POLICY IF EXISTS "deny_anon_wallets" ON public.wallet_pools;
DROP POLICY IF EXISTS "deny_anon_orders" ON public.exchange_orders;

CREATE POLICY "deny_anon_config" ON public.platform_config
    FOR ALL TO anon USING (false) WITH CHECK (false);

CREATE POLICY "deny_anon_methods" ON public.payment_methods
    FOR ALL TO anon USING (false) WITH CHECK (false);

CREATE POLICY "deny_anon_wallets" ON public.wallet_pools
    FOR ALL TO anon USING (false) WITH CHECK (false);

CREATE POLICY "deny_anon_orders" ON public.exchange_orders
    FOR ALL TO anon USING (false) WITH CHECK (false);

-- Atomic RPC function: selects an active receiving account with enough daily limit,
-- resets daily usage automatically on a new Cairo day, increments used_today atomically,
-- and inserts the exchange order in one transaction.
DROP FUNCTION IF EXISTS public.create_exchange_order_atomic(text, text, text, text, numeric, text, text);
DROP FUNCTION IF EXISTS public.create_exchange_order_atomic(text, text, text, text, numeric, text, text, text);
CREATE OR REPLACE FUNCTION public.create_exchange_order_atomic(
    p_direction text,
    p_wallet_provider text,
    p_send_method text,
    p_receive_method text,
    p_receive_amount numeric,
    p_sender_account text,
    p_receiver_account text,
    p_target_account text DEFAULT NULL,
    p_destination_provider text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_cfg public.platform_config%ROWTYPE;
    v_pool public.wallet_pools%ROWTYPE;
    v_pool_provider text;
    v_source_kind text;
    v_destination_provider text;
    v_destination_kind text;
    v_per_mille integer;
    v_send_amount numeric(12,2);
    v_order_code text;
    v_order_secret text;
    v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Cairo')::date;
    v_order public.exchange_orders%ROWTYPE;
    v_attempt int := 0;
BEGIN
    IF p_direction NOT IN ('cash_to_instapay', 'instapay_to_cash') THEN
        RAISE EXCEPTION 'INVALID_DIRECTION: مسار التحويل غير صحيح';
    END IF;

    -- Source method is the one the customer pays into; any active method can be chosen.
    SELECT kind INTO v_source_kind
    FROM public.payment_methods
    WHERE method_key = p_wallet_provider AND is_active = true;
    IF v_source_kind IS NULL THEN
        RAISE EXCEPTION 'INVALID_PROVIDER: وسيلة الإرسال غير صحيحة أو غير متاحة';
    END IF;

    IF (v_source_kind = 'wallet' AND p_direction <> 'cash_to_instapay')
       OR (v_source_kind = 'instapay' AND p_direction <> 'instapay_to_cash') THEN
        RAISE EXCEPTION 'INVALID_DIRECTION: مسار التحويل غير صحيح';
    END IF;

    v_destination_provider := nullif(trim(coalesce(p_destination_provider, '')), '');
    IF v_destination_provider IS NULL OR v_destination_provider = p_wallet_provider THEN
        RAISE EXCEPTION 'INVALID_PROVIDER: وسيلة الاستلام غير صحيحة';
    END IF;
    SELECT kind INTO v_destination_kind
    FROM public.payment_methods
    WHERE method_key = v_destination_provider AND is_active = true;
    IF v_destination_kind IS NULL THEN
        RAISE EXCEPTION 'INVALID_PROVIDER: وسيلة الاستلام غير صحيحة أو غير متاحة';
    END IF;

    IF p_sender_account IS NULL OR length(trim(p_sender_account)) < 4 THEN
        RAISE EXCEPTION 'INVALID_SENDER: بيانات المرسل غير صحيحة';
    END IF;
    IF p_receiver_account IS NULL OR length(trim(p_receiver_account)) < 4 THEN
        RAISE EXCEPTION 'INVALID_RECEIVER: بيانات المستلم غير صحيحة';
    END IF;

    SELECT * INTO v_cfg FROM public.platform_config WHERE id = 1 FOR UPDATE;
    IF NOT FOUND OR NOT v_cfg.site_open THEN
        RAISE EXCEPTION 'SERVICE_CLOSED: الخدمة متوقفة حالياً';
    END IF;

    IF p_receive_amount IS NULL OR p_receive_amount < v_cfg.min_amount OR p_receive_amount > v_cfg.max_amount THEN
        RAISE EXCEPTION 'AMOUNT_OUT_OF_RANGE: المبلغ خارج الحدود المسموحة';
    END IF;

    IF v_source_kind = 'instapay' THEN
        v_per_mille := v_cfg.per_mille_insta_to_cash;
    ELSE
        v_per_mille := v_cfg.per_mille_cash_to_insta;
    END IF;
    -- The customer sends to the platform account of the chosen source method
    v_pool_provider := p_wallet_provider;

    v_send_amount := CEIL(p_receive_amount * (1 + (v_per_mille::numeric / 1000)));

    -- Reset daily usage if a new Cairo date has started
    UPDATE public.wallet_pools
    SET used_today = 0, reset_date = v_today
    WHERE provider = v_pool_provider AND reset_date < v_today;

    -- Lock and pick the most-available active wallet/account that fits send_amount
    SELECT * INTO v_pool
    FROM public.wallet_pools
    WHERE provider = v_pool_provider
      AND account_type IN ('receive', 'both')
      AND is_active = true
      AND (daily_limit - used_today) >= v_send_amount
      AND (p_target_account IS NULL OR trim(p_target_account) = '' OR account_value = trim(p_target_account))
    ORDER BY (daily_limit - used_today) DESC, id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'WALLET_LIMIT_REACHED: لا توجد محفظة أو حساب متاح بالحد المطلوب حالياً';
    END IF;

    UPDATE public.wallet_pools
    SET used_today = used_today + v_send_amount
    WHERE id = v_pool.id;

    v_order_secret := md5(random()::text || clock_timestamp()::text || p_sender_account || random()::text);

    -- Generate a unique order code with a few retries
    LOOP
        v_attempt := v_attempt + 1;
        v_order_code := 'IC-' || floor(100000 + random() * 900000)::int::text;
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.exchange_orders WHERE order_code = v_order_code);
        IF v_attempt >= 5 THEN
            RAISE EXCEPTION 'ORDER_CODE_CONFLICT: تعذر إنشاء رقم طلب فريد، حاول مرة أخرى';
        END IF;
    END LOOP;

    INSERT INTO public.exchange_orders (
        order_code,
        order_secret,
        direction,
        wallet_provider,
        destination_provider,
        send_method,
        receive_method,
        send_amount,
        receive_amount,
        target_account,
        sender_account,
        receiver_account,
        status
    )
    VALUES (
        v_order_code,
        v_order_secret,
        p_direction,
        p_wallet_provider,
        v_destination_provider,
        left(trim(p_send_method), 80),
        left(trim(p_receive_method), 80),
        v_send_amount,
        p_receive_amount,
        v_pool.account_value,
        left(trim(p_sender_account), 120),
        left(trim(p_receiver_account), 120),
        'pending'
    )
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
        'order', to_jsonb(v_order),
        'remaining_daily_limit', (v_pool.daily_limit - (v_pool.used_today + v_send_amount))
    );
END;
$$;

-- The Worker authenticates with the service_role key.
-- New Supabase projects do not always grant table privileges to this role automatically.
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

