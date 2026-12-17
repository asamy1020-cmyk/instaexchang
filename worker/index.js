export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const corsHeaders = buildCorsHeaders(env, origin);

    // Reject disallowed browser origins when ALLOWED_ORIGIN is configured
    if (origin && env.ALLOWED_ORIGIN && env.ALLOWED_ORIGIN !== "*" && !isOriginAllowed(env, origin)) {
      return json({ error: "Origin not allowed" }, 403, corsHeaders);
    }

    if (request.method === "OPTIONS") {
      // Preflight
      if (origin && env.ALLOWED_ORIGIN && env.ALLOWED_ORIGIN !== "*" && !isOriginAllowed(env, origin)) {
        return new Response(null, { status: 403, headers: corsHeaders });
      }
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const jsonResp = (data, status = 200) => json(data, status, corsHeaders);

    try {
      // Basic in-memory best-effort rate limiting (per isolate)
      const rl = rateLimit(request, url.pathname);
      if (!rl.ok) {
        return jsonResp({ error: "طلبات كثيرة جدًا، حاول مرة أخرى بعد قليل." }, 429);
      }

      if (url.pathname === "/api/config" && request.method === "GET") {
        const rows = await sbSelect(env, "platform_config?id=eq.1&select=id,site_open,work_hours,vodafone_wallet,etisalat_wallet,orange_wallet,instapay_ipa,whatsapp_number,per_mille_cash_to_insta,per_mille_insta_to_cash,min_amount,max_amount,updated_at");
        return jsonResp(rows[0] || {});
      }

      if (url.pathname === "/api/methods" && request.method === "GET") {
        const rows = await sbSelect(
          env,
          "payment_methods?is_active=eq.true&order=sort_order.asc,id.asc&select=id,method_key,label,kind,sort_order"
        );
        return jsonResp({ methods: rows || [] });
      }

      if (url.pathname === "/api/receiving-account" && request.method === "GET") {
        const provider = String(url.searchParams.get("provider") || "").trim().toLowerCase();
        const amount = toMoney(url.searchParams.get("amount") || 0);
        if (!/^[a-z0-9_-]{2,40}$/.test(provider)) {
          return jsonResp({ error: "وسيلة غير صحيحة" }, 400);
        }
        if (!Number.isFinite(amount) || amount < 0 || amount > 1000000) {
          return jsonResp({ error: "المبلغ غير صحيح" }, 400);
        }
        const methodRows = await sbSelect(
          env,
          `payment_methods?method_key=eq.${encodeURIComponent(provider)}&is_active=eq.true&select=method_key&limit=1`
        );
        if (!methodRows || methodRows.length === 0) {
          return jsonResp({ error: "وسيلة غير صحيحة أو غير متاحة" }, 400);
        }
        const rows = await sbSelect(
          env,
          `wallet_pools?provider=eq.${encodeURIComponent(provider)}&account_type=in.(receive,both)&is_active=eq.true&select=id,account_value,daily_limit,used_today,reset_date`
        );
        const today = cairoDateString();
        const available = (rows || [])
          .map(r => {
            const used = r.reset_date && r.reset_date < today ? 0 : Number(r.used_today || 0);
            return {
              id: Number(r.id),
              account_value: r.account_value,
              remaining: Number(r.daily_limit || 0) - used
            };
          })
          .filter(r => r.remaining >= amount)
          .sort((a, b) => (b.remaining - a.remaining) || (a.id - b.id));
        return jsonResp({ provider, account: available[0]?.account_value || null });
      }

      if (url.pathname === "/api/orders" && request.method === "POST") {
        const body = await readJson(request);
        const validationError = validateOrderInput(body);
        if (validationError) return jsonResp({ error: validationError }, 400);

        const direction = String(body.direction);
        const walletProvider = String(body.wallet_provider || "").trim().toLowerCase();
        const destinationProvider = String(body.destination_provider || "").trim().toLowerCase();

        const sourceRows = await sbSelect(
          env,
          `payment_methods?method_key=eq.${encodeURIComponent(walletProvider)}&is_active=eq.true&select=method_key,kind&limit=1`
        );
        if (!sourceRows || sourceRows.length === 0) {
          return jsonResp({ error: "وسيلة الإرسال غير صحيحة أو غير متاحة حالياً" }, 400);
        }
        const destRows = await sbSelect(
          env,
          `payment_methods?method_key=eq.${encodeURIComponent(destinationProvider)}&is_active=eq.true&select=method_key,kind&limit=1`
        );
        if (!destRows || destRows.length === 0 || destinationProvider === walletProvider) {
          return jsonResp({ error: "وسيلة الاستلام غير صحيحة أو غير متاحة حالياً" }, 400);
        }

        const sourceKind = String(sourceRows[0].kind);
        const expectedDirection = sourceKind === "wallet" ? "cash_to_instapay" : "instapay_to_cash";
        if (direction !== expectedDirection) {
          return jsonResp({ error: "مسار التحويل غير صحيح" }, 400);
        }

        const senderAccount = normalizeText(body.sender_account, 120);
        const receiverAccount = normalizeText(body.receiver_account, 120);
        const walletLike = /^[0-9+\s]{8,20}$/;
        const ipaLike = /^[a-zA-Z0-9@._-]{5,120}$/;
        if (sourceKind === "wallet"
          ? !walletLike.test(senderAccount)
          : (!ipaLike.test(senderAccount) || !senderAccount.includes("@"))) {
          return jsonResp({ error: "بيانات المرسل غير صحيحة" }, 400);
        }
        if (String(destRows[0].kind) === "wallet"
          ? !walletLike.test(receiverAccount)
          : (!ipaLike.test(receiverAccount) || !receiverAccount.includes("@"))) {
          return jsonResp({ error: "بيانات المستلم غير صحيحة" }, 400);
        }

        const sendMethod = normalizeText(body.send_method, 80);
        const receiveMethod = normalizeText(body.receive_method, 80);
        const receiveAmount = toMoney(body.receive_amount);
        const targetAccount = normalizeText(body.target_account, 120);

        const rpcResult = await sbRpc(env, "create_exchange_order_atomic", {
          p_direction: direction,
          p_wallet_provider: walletProvider,
          p_send_method: sendMethod,
          p_receive_method: receiveMethod,
          p_receive_amount: receiveAmount,
          p_sender_account: senderAccount,
          p_receiver_account: receiverAccount,
          p_target_account: targetAccount || null,
          p_destination_provider: destinationProvider
        });

        const order = rpcResult?.order;
        if (order && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
          const msg =
            `🔔 طلب تحويل جديد — InstaExchang\n` +
            `• رقم الطلب: ${order.order_code}\n` +
            `• المسار: ${safeTg(order.send_method)} ➔ ${safeTg(order.receive_method)}\n` +
            `• المبلغ المُرسل: ${order.send_amount} ج.م\n` +
            `• المبلغ الصافي: ${order.receive_amount} ج.م\n` +
            `• حساب/رقم الاستقبال (للمحوّل إليه): ${safeTg(order.target_account)}\n` +
            `• من: ${safeTg(order.sender_account)}\n` +
            `• إلى: ${safeTg(order.receiver_account)}`;
          ctx.waitUntil(sendTelegramAlert(env, msg));
        }

        // Return only safe public fields (includes order_secret for owner tracking)
        return jsonResp({ order: sanitizePublicOrder(order) }, 201);
      }

      if (url.pathname === "/api/orders/lookup" && request.method === "GET") {
        const codesParam = (url.searchParams.get("codes") || "").trim();
        const secret = (url.searchParams.get("secret") || "").trim();
        const codeSingle = (url.searchParams.get("code") || "").trim();

        // New secure mode: single order code + secret
        if (codeSingle || secret) {
          if (!/^IC-\d{6}$/.test(codeSingle) || !/^[a-f0-9]{16,128}$/i.test(secret)) {
            return jsonResp({ orders: [] });
          }
          const rows = await sbSelect(
            env,
            `exchange_orders?order_code=eq.${encodeURIComponent(codeSingle)}&order_secret=eq.${encodeURIComponent(secret.toLowerCase())}&select=order_code,send_method,receive_method,send_amount,receive_amount,target_account,receiver_account,status,admin_note,created_at&limit=1`
          );
          return jsonResp({ orders: (rows || []).map(sanitizePublicLookupOrder) });
        }

        // Legacy mode (no secrets): only return minimal status fields to reduce data leakage
        if (!codesParam) return jsonResp({ orders: [] });
        const codes = codesParam
          .split(",")
          .map(c => c.trim().toUpperCase())
          .filter(c => /^IC-\d{6}$/.test(c))
          .slice(0, 20);
        if (codes.length === 0) return jsonResp({ orders: [] });
        const inList = codes.map(c => `"${c}"`).join(",");
        const rows = await sbSelect(
          env,
          `exchange_orders?order_code=in.(${encodeURIComponent(inList)})&order=created_at.desc&select=order_code,status,created_at`
        );
        // Explicitly mark as legacy minimal response
        return jsonResp({ orders: (rows || []).map(o => ({ order_code: o.order_code, status: o.status, created_at: o.created_at, _limited: true })) });
      }

      if (url.pathname === "/api/admin/login" && request.method === "POST") {
        const body = await readJson(request);
        const username = String(body?.username || "");
        const password = String(body?.password || "");
        if (!env.ADMIN_USER || !env.ADMIN_PASS || !env.SESSION_SECRET) {
          return jsonResp({ error: "إعدادات المصادقة غير مكتملة على الخادم" }, 500);
        }
        if (username === env.ADMIN_USER && password === env.ADMIN_PASS) {
          const token = await signSession(env.SESSION_SECRET, username);
          return jsonResp({ token });
        }
        return jsonResp({ error: "بيانات الدخول غير صحيحة" }, 401);
      }

      if (url.pathname.startsWith("/api/admin/")) {
        const auth = request.headers.get("Authorization") || "";
        const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        const valid = await verifySession(env.SESSION_SECRET, token);
        if (!valid) return jsonResp({ error: "غير مصرح" }, 401);

        if (url.pathname === "/api/admin/methods" && request.method === "GET") {
          const rows = await sbSelect(
            env,
            "payment_methods?order=sort_order.asc,id.asc&select=*"
          );
          return jsonResp({ methods: rows || [] });
        }

        if (url.pathname === "/api/admin/methods" && request.method === "POST") {
          const body = await readJson(request);
          const label = normalizeText(body?.label, 40);
          const kind = String(body?.kind || "wallet").trim().toLowerCase();
          let methodKey = String(body?.method_key || "").trim().toLowerCase();
          if (label.length < 2) return jsonResp({ error: "اسم الوسيلة قصير جدًا" }, 400);
          if (!['wallet', 'instapay'].includes(kind)) return jsonResp({ error: "نوع الوسيلة غير صحيح" }, 400);

          if (!methodKey) {
            methodKey = randomMethodKey();
          } else if (!/^[a-z0-9_-]{2,40}$/.test(methodKey)) {
            return jsonResp({ error: "كود الوسيلة يجب أن يكون أحرفًا إنجليزية صغيرة وأرقامًا و _ أو - (2 إلى 40)" }, 400);
          }

          const lastRows = await sbSelect(env, "payment_methods?select=sort_order&order=sort_order.desc&limit=1");
          const requestedOrder = Number(body?.sort_order);
          const sortOrder = Number.isFinite(requestedOrder)
            ? requestedOrder
            : Number(lastRows?.[0]?.sort_order || 0) + 10;

          try {
            const inserted = await sbInsert(env, "payment_methods", {
              method_key: methodKey,
              label,
              kind,
              is_active: true,
              sort_order: sortOrder
            });
            return jsonResp({ method: inserted[0] }, 201);
          } catch (e) {
            if (String(e?.message || "").includes("duplicate key")) {
              return jsonResp({ error: "كود الوسيلة مستخدم بالفعل" }, 409);
            }
            throw e;
          }
        }

        const methodMatch = url.pathname.match(/^\/api\/admin\/methods\/(\d+)$/);
        if (methodMatch && request.method === "PATCH") {
          const id = Number(methodMatch[1]);
          const rows = await sbSelect(env, `payment_methods?id=eq.${id}&select=*&limit=1`);
          if (!rows || rows.length === 0) return jsonResp({ error: "الوسيلة غير موجودة" }, 404);
          const current = rows[0];
          const body = await readJson(request);
          const patch = {};

          if (body.label !== undefined) {
            const label = normalizeText(body.label, 40);
            if (label.length < 2) return jsonResp({ error: "اسم الوسيلة قصير جدًا" }, 400);
            patch.label = label;
          }
          if (body.is_active !== undefined) {
            patch.is_active = body.is_active === true || body.is_active === "true";
          }
          if (body.sort_order !== undefined) {
            const so = Number(body.sort_order);
            if (!Number.isFinite(so)) return jsonResp({ error: "ترتيب الوسيلة غير صحيح" }, 400);
            patch.sort_order = so;
          }
          if (Object.keys(patch).length === 0) return jsonResp({ error: "لا يوجد بيانات للتحديث" }, 400);
          const updated = await sbPatch(env, `payment_methods?id=eq.${id}`, patch);
          return jsonResp({ method: updated[0] });
        }

        if (url.pathname === "/api/admin/config" && request.method === "PUT") {
          const body = await readJson(request);
          const cfg = normalizeConfigPatch(body);
          if (cfg.error) return jsonResp({ error: cfg.error }, 400);

          const updated = await sbPatch(env, "platform_config?id=eq.1", {
            site_open: cfg.site_open,
            work_hours: cfg.work_hours,
            vodafone_wallet: cfg.vodafone_wallet,
            etisalat_wallet: cfg.etisalat_wallet,
            orange_wallet: cfg.orange_wallet,
            instapay_ipa: cfg.instapay_ipa,
            whatsapp_number: cfg.whatsapp_number,
            per_mille_cash_to_insta: cfg.per_mille_cash_to_insta,
            per_mille_insta_to_cash: cfg.per_mille_insta_to_cash,
            min_amount: cfg.min_amount,
            max_amount: cfg.max_amount,
            updated_at: new Date().toISOString()
          });
          return jsonResp({ config: updated[0] });
        }

        if (url.pathname === "/api/admin/wallets" && request.method === "GET") {
          const rows = await sbSelect(env, "wallet_pools?order=id.asc&select=*");
          return jsonResp({ wallets: rows || [] });
        }

        if (url.pathname === "/api/admin/wallets" && request.method === "POST") {
          const body = await readJson(request);
          const provider = String(body?.provider || "").trim().toLowerCase();
          const accountValue = normalizeText(body?.account_value, 120);
          const dailyLimit = toMoney(body?.daily_limit);
          const accountType = body?.account_type === undefined || body?.account_type === null || body?.account_type === ""
            ? "receive"
            : normalizeAccountType(body.account_type);
          if (!/^[a-z0-9_-]{2,40}$/.test(provider)) {
            return jsonResp({ error: "وسيلة غير صحيحة" }, 400);
          }
          const methodRows = await sbSelect(
            env,
            `payment_methods?method_key=eq.${encodeURIComponent(provider)}&select=method_key&limit=1`
          );
          if (!methodRows || methodRows.length === 0) {
            return jsonResp({ error: "الوسيلة غير موجودة. أضفها من قسم وسائل التحويل أولاً" }, 400);
          }
          if (!accountValue || accountValue.length < 4) return jsonResp({ error: "الرقم/العنوان غير صالح" }, 400);
          if (!Number.isFinite(dailyLimit) || dailyLimit < 0 || dailyLimit > 1000000) {
            return jsonResp({ error: "الحد اليومي غير صالح" }, 400);
          }
          if (!accountType) return jsonResp({ error: "نوع الحساب غير صحيح" }, 400);
          const inserted = await sbInsert(env, "wallet_pools", {
            provider,
            account_value: accountValue,
            daily_limit: dailyLimit,
            used_today: 0,
            is_active: true,
            account_type: accountType
          });
          return jsonResp({ wallet: inserted[0] }, 201);
        }

        const walletMatch = url.pathname.match(/^\/api\/admin\/wallets\/(\d+)$/);
        if (walletMatch && request.method === "PATCH") {
          const id = Number(walletMatch[1]);
          const body = await readJson(request);
          const patch = {};
          if (body.account_value !== undefined) {
            const v = normalizeText(body.account_value, 120);
            if (v.length < 4) return jsonResp({ error: "الرقم/العنوان غير صالح" }, 400);
            patch.account_value = v;
          }
          if (body.daily_limit !== undefined) {
            const v = toMoney(body.daily_limit);
            if (!Number.isFinite(v) || v < 0 || v > 1000000) return jsonResp({ error: "الحد اليومي غير صالح" }, 400);
            patch.daily_limit = v;
          }
          if (body.account_type !== undefined) {
            const t = normalizeAccountType(body.account_type);
            if (!t) return jsonResp({ error: "نوع الحساب غير صحيح" }, 400);
            patch.account_type = t;
          }
          if (body.is_active !== undefined) {
            patch.is_active = body.is_active === true || body.is_active === "true";
          }
          if (body.reset_used_today === true) {
            patch.used_today = 0;
            patch.reset_date = cairoDateString();
          }
          if (Object.keys(patch).length === 0) return jsonResp({ error: "لا يوجد بيانات للتحديث" }, 400);
          const updated = await sbPatch(env, `wallet_pools?id=eq.${id}`, patch);
          return jsonResp({ wallet: updated[0] });
        }

        if (url.pathname === "/api/admin/orders" && request.method === "GET") {
          const rows = await sbSelect(env, "exchange_orders?order=created_at.desc&limit=100&select=*");
          return jsonResp({ orders: rows || [] });
        }

        const match = url.pathname.match(/^\/api\/admin\/orders\/(\d+)$/);
        if (match && request.method === "PATCH") {
          const id = Number(match[1]);
          const body = await readJson(request);
          const status = String(body.status || "pending");
          if (!['pending', 'completed', 'rejected'].includes(status)) {
            return jsonResp({ error: "حالة غير صحيحة" }, 400);
          }
          const updated = await sbPatch(env, `exchange_orders?id=eq.${id}`, {
            status,
            admin_note: body.admin_note ? normalizeText(body.admin_note, 300) : null
          });
          return jsonResp({ order: updated[0] });
        }
      }

      return jsonResp({ error: "Not Found" }, 404);
    } catch (err) {
      const msg = String(err && err.message ? err.message : "");
      if (msg.includes("WALLET_LIMIT_REACHED")) {
        return jsonResp({ error: "عذراً، تم الوصول للحد اليومي للمحافظ المتاحة حالياً. جرّب لاحقاً." }, 409);
      }
      if (msg.includes("SERVICE_CLOSED")) {
        return jsonResp({ error: "عذراً، الخدمة متوقفة حالياً." }, 400);
      }
      if (msg.includes("AMOUNT_OUT_OF_RANGE")) {
        return jsonResp({ error: "عذراً، المبلغ خارج الحدود المسموحة." }, 400);
      }
      if (msg.includes("ORDER_CODE_CONFLICT")) {
        return jsonResp({ error: "تعذر إنشاء رقم طلب فريد، حاول مرة أخرى." }, 409);
      }
      if (msg.includes("INVALID_")) {
        return jsonResp({ error: cleanErrorMessage(msg) }, 400);
      }
      return jsonResp({ error: "حدث خطأ في الخادم" }, 500);
    }
  }
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
  });
}

function buildCorsHeaders(env, origin) {
  const allowed = resolveAllowedOrigin(env, origin);
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (allowed) headers["Access-Control-Allow-Origin"] = allowed;
  return headers;
}

function isOriginAllowed(env, origin) {
  if (!env.ALLOWED_ORIGIN || env.ALLOWED_ORIGIN === "*") return true;
  const list = env.ALLOWED_ORIGIN.split(",").map(s => s.trim()).filter(Boolean);
  return list.includes(origin);
}

function resolveAllowedOrigin(env, origin) {
  if (!env.ALLOWED_ORIGIN || env.ALLOWED_ORIGIN === "*") return "*";
  const list = env.ALLOWED_ORIGIN.split(",").map(s => s.trim()).filter(Boolean);
  if (origin && list.includes(origin)) return origin;
  // For non-browser / same-origin server calls without Origin
  return list[0] || "null";
}

async function readJson(request) {
  const ct = (request.headers.get("Content-Type") || "").toLowerCase();
  if (!ct.includes("application/json")) {
    // Allow empty/other only if body is actually json; try anyway safely
  }
  try {
    return await request.json();
  } catch (_) {
    throw new Error("INVALID_JSON: صيغة الطلب غير صحيحة");
  }
}

function normalizeText(v, maxLen) {
  return String(v ?? "").trim().slice(0, maxLen);
}

function toMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100) / 100;
}

function randomMethodKey() {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return "m_" + Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
}

function normalizeAccountType(v) {
  const t = String(v ?? "").trim().toLowerCase();
  return ['receive', 'send', 'both'].includes(t) ? t : null;
}

function validateOrderInput(body) {
  if (!body || typeof body !== "object") return "بيانات الطلب غير صحيحة";
  const direction = String(body.direction || "");
  const walletProvider = String(body.wallet_provider || "").trim().toLowerCase();
  const destinationProvider = String(body.destination_provider || "").trim().toLowerCase();
  const sendMethod = normalizeText(body.send_method, 80);
  const receiveMethod = normalizeText(body.receive_method, 80);
  const senderAccount = normalizeText(body.sender_account, 120);
  const receiverAccount = normalizeText(body.receiver_account, 120);
  const receiveAmount = toMoney(body.receive_amount);

  if (!['cash_to_instapay', 'instapay_to_cash'].includes(direction)) return "مسار التحويل غير صحيح";
  if (!/^[a-z0-9_-]{2,40}$/.test(walletProvider)) return "وسيلة التحويل غير صحيحة";
  if (!/^[a-z0-9_-]{2,40}$/.test(destinationProvider)) return "وسيلة الاستلام غير صحيحة";
  if (walletProvider === destinationProvider) return "يجب اختيار وسيلة استلام مختلفة";
  if (!sendMethod || !receiveMethod) return "بيانات طريقة الإرسال/الاستلام غير مكتملة";
  if (!Number.isFinite(receiveAmount) || receiveAmount <= 0) return "يرجى إدخال مبلغ صحيح";
  if (receiveAmount > 200000) return "المبلغ كبير جدًا";
  if (senderAccount.length < 4 || senderAccount.length > 120) return "بيانات المرسل غير صحيحة";
  if (receiverAccount.length < 4 || receiverAccount.length > 120) return "بيانات المستلم غير صحيحة";

  // Format checks depend on each chosen method's kind and are done after loading the methods.
  return null;
}

function normalizeConfigPatch(body) {
  if (!body || typeof body !== "object") return { error: "بيانات غير صحيحة" };
  const out = {
    site_open: Boolean(body.site_open),
    work_hours: normalizeText(body.work_hours, 120),
    vodafone_wallet: normalizeText(body.vodafone_wallet, 40),
    etisalat_wallet: normalizeText(body.etisalat_wallet, 40),
    orange_wallet: normalizeText(body.orange_wallet, 40),
    instapay_ipa: normalizeText(body.instapay_ipa, 120),
    whatsapp_number: normalizeText(body.whatsapp_number, 30),
    per_mille_cash_to_insta: Number(body.per_mille_cash_to_insta),
    per_mille_insta_to_cash: Number(body.per_mille_insta_to_cash),
    min_amount: toMoney(body.min_amount ?? 1000),
    max_amount: toMoney(body.max_amount ?? 60000),
  };

  const phoneLike = /^[0-9+\s]{8,20}$/;
  const ipaLike = /^[a-zA-Z0-9@._-]{5,120}$/;
  if (!out.work_hours) return { error: "مواعيد العمل مطلوبة" };
  if (!phoneLike.test(out.vodafone_wallet)) return { error: "رقم فودافون كاش غير صحيح" };
  if (!phoneLike.test(out.etisalat_wallet)) return { error: "رقم اتصالات كاش غير صحيح" };
  if (!phoneLike.test(out.orange_wallet)) return { error: "رقم أورنج كاش غير صحيح" };
  if (!ipaLike.test(out.instapay_ipa) || !out.instapay_ipa.includes('@')) return { error: "عنوان إنستاباي غير صحيح" };
  if (!/^[0-9+\s]{8,20}$/.test(out.whatsapp_number)) return { error: "رقم واتساب غير صحيح" };
  if (!Number.isInteger(out.per_mille_cash_to_insta) || out.per_mille_cash_to_insta < 0 || out.per_mille_cash_to_insta > 200) return { error: "عمولة كاش→إنستا غير صحيحة" };
  if (!Number.isInteger(out.per_mille_insta_to_cash) || out.per_mille_insta_to_cash < 0 || out.per_mille_insta_to_cash > 200) return { error: "عمولة إنستا→كاش غير صحيحة" };
  if (!Number.isFinite(out.min_amount) || !Number.isFinite(out.max_amount) || out.min_amount < 100 || out.max_amount < out.min_amount || out.max_amount > 1000000) {
    return { error: "حدود المبلغ غير صحيحة" };
  }
  return out;
}

function cleanErrorMessage(msg) {
  // Strip internal prefixes like INVALID_X:
  return msg.replace(/^[A-Z_]+:\s*/,'') || "بيانات غير صحيحة";
}

function sanitizePublicOrder(order) {
  if (!order) return order;
  return {
    id: order.id,
    order_code: order.order_code,
    order_secret: order.order_secret,
    direction: order.direction,
    wallet_provider: order.wallet_provider,
    send_method: order.send_method,
    receive_method: order.receive_method,
    send_amount: order.send_amount,
    receive_amount: order.receive_amount,
    target_account: order.target_account,
    sender_account: order.sender_account,
    receiver_account: order.receiver_account,
    status: order.status,
    admin_note: order.admin_note,
    created_at: order.created_at
  };
}

function sanitizePublicLookupOrder(order) {
  if (!order) return order;
  return {
    order_code: order.order_code,
    send_method: order.send_method,
    receive_method: order.receive_method,
    send_amount: order.send_amount,
    receive_amount: order.receive_amount,
    target_account: order.target_account,
    receiver_account: order.receiver_account,
    status: order.status,
    admin_note: order.admin_note,
    created_at: order.created_at
  };
}

async function sendTelegramAlert(env, text) {
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: String(text).slice(0, 3900)
      })
    });
  } catch (_) {}
}

function safeTg(v) {
  return String(v ?? "").replace(/[\r\n\t]+/g, " ").slice(0, 120);
}

function sbHeaders(env, prefer = "") {
  const h = {
    "apikey": env.SUPABASE_SERVICE_ROLE_KEY,
    "Authorization": `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json"
  };
  if (prefer) h["Prefer"] = prefer;
  return h;
}

async function sbSelect(env, query) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${query}`, {
    headers: sbHeaders(env)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || data?.error || "DB_SELECT_ERROR");
  return data;
}

async function sbInsert(env, table, row) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: sbHeaders(env, "return=representation"),
    body: JSON.stringify(row)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || data?.error || "DB_INSERT_ERROR");
  return data;
}

async function sbPatch(env, filterQuery, patch) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${filterQuery}`, {
    method: "PATCH",
    headers: sbHeaders(env, "return=representation"),
    body: JSON.stringify(patch)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || data?.error || "DB_PATCH_ERROR");
  return data;
}

async function sbRpc(env, fnName, args) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: sbHeaders(env),
    body: JSON.stringify(args)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error || "RPC_ERROR");
  }
  return data;
}

async function signSession(secret, user) {
  const exp = Date.now() + 1000 * 60 * 60 * 12;
  const payload = btoa(JSON.stringify({ u: user, exp }));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const sig = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payload}.${sig}`;
}

async function verifySession(secret, token) {
  try {
    if (!secret || !token || !token.includes(".")) return false;
    const [payload, sig] = token.split(".");
    if (!payload || !sig) return false;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = base64UrlToBytes(sig);
    const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(payload));
    if (!ok) return false;
    const data = JSON.parse(atob(payload));
    return data.exp > Date.now() && typeof data.u === "string";
  } catch (_) {
    return false;
  }
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(str) {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

function cairoDateString() {
  // YYYY-MM-DD in Africa/Cairo
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  const d = parts.find(p => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

// Best-effort in-memory rate limit (per worker isolate). Good as a basic shield.
const __rlBuckets = new Map();
function rateLimit(request, pathname) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Date.now();
  let limit = 120; // default per minute
  let windowMs = 60_000;
  if (pathname === "/api/admin/login") { limit = 10; windowMs = 10 * 60_000; }
  else if (pathname === "/api/orders" && request.method === "POST") { limit = 20; windowMs = 10 * 60_000; }
  else if (pathname === "/api/orders/lookup") { limit = 60; windowMs = 10 * 60_000; }

  const key = `${ip}:${pathname}:${request.method}`;
  const entry = __rlBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    __rlBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true };
  }
  entry.count += 1;
  if (entry.count > limit) return { ok: false, resetAt: entry.resetAt };
  return { ok: true };
}
