const API_BASE = (window.INSTACASH_API_BASE || "").replace(/\/$/, "");
let adminToken = sessionStorage.getItem("instacash_admin_token") || "";
let adminConfig = {};
let adminMethods = [];

function $(id) { return document.getElementById(id); }

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function authHeaders() {
    return {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${adminToken}`
    };
}

function showLoginError(msg) {
    alert(msg);
}

function setBusy(btn, busy, text) {
    if (!btn) return;
    btn.disabled = busy;
    if (busy) {
        btn.dataset.oldText = btn.textContent;
        btn.textContent = text || "جارٍ التنفيذ...";
    } else if (btn.dataset.oldText) {
        btn.textContent = btn.dataset.oldText;
        delete btn.dataset.oldText;
    }
}

async function apiFetch(path, options = {}) {
    if (!API_BASE) throw new Error("لم يتم ضبط رابط API_BASE في لوحة الإدارة.");
    const res = await fetch(`${API_BASE}${path}`, { cache: "no-store", ...options });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const msg = data && data.error ? data.error : `HTTP ${res.status}`;
        throw new Error(msg);
    }
    return data;
}

async function loginAdmin(btnEl) {
    const btn = btnEl || null;
    if (!API_BASE) {
        alert("يرجى ضبط رابط API_BASE أولاً داخل admin/index.html أو admin/admin.js.");
        return;
    }
    const username = $("loginUser").value.trim();
    const password = $("loginPass").value;
    if (!username || !password) {
        alert("أدخل اسم المستخدم وكلمة المرور");
        return;
    }
    try {
        setBusy(btn, true, "جارٍ تسجيل الدخول...");
        const data = await apiFetch('/api/admin/login', {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password })
        });
        if (!data.token) throw new Error("لم يتم استلام رمز الدخول");
        adminToken = data.token;
        sessionStorage.setItem("instacash_admin_token", adminToken);
        showDashboard();
    } catch (e) {
        showLoginError(e.message || "فشل تسجيل الدخول");
    } finally {
        setBusy(btn, false);
    }
}

function logoutAdmin() {
    adminToken = "";
    sessionStorage.removeItem("instacash_admin_token");
    $("dashboard").classList.add("hidden");
    $("loginCard").classList.remove("hidden");
    const actions = $("adminActions");
    if (actions) actions.classList.add("hidden");
}

async function showDashboard() {
    $("loginCard").classList.add("hidden");
    $("dashboard").classList.remove("hidden");
    const actions = $("adminActions");
    if (actions) actions.classList.remove("hidden");
    await loadAdminData();
}

async function loadAdminData() {
    try {
        const cfg = await apiFetch('/api/config');
        adminConfig = cfg || {};
        $("siteOpen").value = String(Boolean(cfg.site_open));
        $("workHours").value = cfg.work_hours || "";
        $("whatsappNumber").value = cfg.whatsapp_number || "";
        $("perMilleCashToInsta").value = cfg.per_mille_cash_to_insta ?? 20;
        $("perMilleInstaToCash").value = cfg.per_mille_insta_to_cash ?? 20;
        $("minAmount").value = cfg.min_amount ?? 1000;
        $("maxAmount").value = cfg.max_amount ?? 60000;
    } catch (e) {
        console.error(e);
        alert("تعذر تحميل الإعدادات: " + e.message);
    }

    await loadMethods();
    await Promise.all([loadWallets(), loadOrders()]);
}

async function loadMethods() {
    try {
        const data = await apiFetch('/api/admin/methods', { headers: authHeaders() });
        adminMethods = data.methods || [];
        renderMethods();
        populateProviderSelect();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("تعذر تحميل وسائل التحويل: " + e.message);
    }
}

function methodName(key, kind) {
    const m = adminMethods.find(x => x.method_key === key);
    if (m) return m.label;
    if (kind === "instapay") return "إنستاباي";
    return key || "—";
}

function populateProviderSelect() {
    const sel = $("newWalletProvider");
    if (!sel) return;
    const previous = sel.value;
    sel.innerHTML = "";
    const list = adminMethods.slice().sort((a, b) => (Number(a.sort_order || 0) - Number(b.sort_order || 0)) || (Number(a.id) - Number(b.id)));
    for (const m of list) {
        const opt = document.createElement("option");
        opt.value = m.method_key;
        opt.textContent = m.label + (m.kind === "instapay" ? " (إنستاباي)" : "") + (m.is_active ? "" : " — موقوفة");
        sel.appendChild(opt);
    }
    if (list.some(m => m.method_key === previous)) sel.value = previous;
}

function renderMethods() {
    const body = $("methodsBody");
    if (!body) return;
    const rows = adminMethods.map(m => {
        const isInsta = m.kind === "instapay";
        return `
            <tr>
                <td><input id="methodLabel-${Number(m.id)}" type="text" value="${escapeHtml(m.label)}" style="min-width:150px;padding:6px;"></td>
                <td>${isInsta ? "إنستاباي / IPA" : "محفظة كاش"}</td>
                <td><code>${escapeHtml(m.method_key)}</code></td>
                <td><input id="methodOrder-${Number(m.id)}" type="number" value="${Number(m.sort_order || 0)}" style="width:80px;padding:6px;"></td>
                <td>
                    <select id="methodActive-${Number(m.id)}" style="padding:6px;">
                        <option value="true" ${m.is_active ? "selected" : ""}>مفعلة</option>
                        <option value="false" ${!m.is_active ? "selected" : ""}>موقوفة</option>
                    </select>
                </td>
                <td><button class="btn btn-sm" onclick="savePaymentMethod(${Number(m.id)})">حفظ</button></td>
            </tr>
        `;
    }).join("");
    body.innerHTML = rows || `<tr><td colspan="6" style="text-align:center;color:#6b7280;">لا توجد وسائل</td></tr>`;
}

async function loadWallets() {
    try {
        const wData = await apiFetch('/api/admin/wallets', { headers: authHeaders() });
        const rows = (wData.wallets || []).map(w => {
            const rem = Number(w.daily_limit || 0) - Number(w.used_today || 0);
            const type = w.account_type || "receive";
            return `
                <tr>
                    <td><b>${escapeHtml(methodName(w.provider, w.kind))}</b><div style="color:#6b7280;font-size:0.7rem;"><code>${escapeHtml(w.provider)}</code></div></td>
                    <td>
                        <select id="type-${w.id}" style="padding:6px;">
                            <option value="both" ${type === "both" ? "selected" : ""}>استقبال وإرسال</option>
                            <option value="receive" ${type === "receive" ? "selected" : ""}>استقبال فقط</option>
                            <option value="send" ${type === "send" ? "selected" : ""}>إرسال فقط</option>
                        </select>
                    </td>
                    <td><input type="text" id="value-${w.id}" value="${escapeHtml(w.account_value)}" style="width:180px;padding:6px;direction:ltr;"></td>
                    <td>${Number(w.used_today || 0).toLocaleString()} ج.م</td>
                    <td>
                        <input type="number" id="limit-${w.id}" value="${Number(w.daily_limit || 0)}" style="width:110px; padding:6px;">
                    </td>
                    <td style="color:#059669;font-weight:700;">${rem.toLocaleString()} ج.م</td>
                    <td>
                        <select id="active-${w.id}" style="padding:6px;">
                            <option value="true" ${w.is_active ? "selected" : ""}>مفعل</option>
                            <option value="false" ${!w.is_active ? "selected" : ""}>موقوف</option>
                        </select>
                    </td>
                    <td style="white-space:nowrap;">
                        <button class="btn btn-sm" onclick="saveWallet(${Number(w.id)})">حفظ</button>
                        <button class="btn btn-sm" style="background:#6b7280;" onclick="resetWalletUsage(${Number(w.id)})">تصفير الاستخدام</button>
                    </td>
                </tr>
            `;
        }).join("");
        $("walletsBody").innerHTML = rows || `<tr><td colspan="8" style="text-align:center;color:#6b7280;">لا توجد حسابات</td></tr>`;
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("تعذر تحميل المحافظ: " + e.message);
    }
}

async function loadOrders() {
    try {
        const data = await apiFetch('/api/admin/orders', { headers: authHeaders() });
        const rows = (data.orders || []).map(o => `
            <tr>
                <td><b>${escapeHtml(o.order_code)}</b><div style="color:#6b7280;font-size:0.72rem;">${escapeHtml(formatDate(o.created_at))}</div></td>
                <td>${escapeHtml(o.send_method)} ➔ ${escapeHtml(o.receive_method)}</td>
                <td>${escapeHtml(o.send_amount)}</td>
                <td style="color:#059669;font-weight:700;">${escapeHtml(o.receive_amount)}</td>
                <td><code>${escapeHtml(o.target_account)}</code></td>
                <td><code>${escapeHtml(o.sender_account)}</code></td>
                <td><code>${escapeHtml(o.receiver_account)}</code></td>
                <td>
                    <select id="st-${o.id}">
                        <option value="pending" ${o.status === "pending" ? "selected" : ""}>قيد المراجعة</option>
                        <option value="completed" ${o.status === "completed" ? "selected" : ""}>مكتمل ✅</option>
                        <option value="rejected" ${o.status === "rejected" ? "selected" : ""}>مرفوض ❌</option>
                    </select>
                    <div style="margin-top:6px;">
                        <input id="note-${o.id}" type="text" placeholder="ملاحظة (اختياري)" value="${escapeHtml(o.admin_note || '')}" style="width:180px; padding:6px;">
                    </div>
                </td>
                <td><button class="btn btn-sm" onclick="updateOrderStatus(${o.id})">تحديث</button></td>
            </tr>
        `).join("");
        $("ordersBody").innerHTML = rows || `<tr><td colspan="9" style="text-align:center;color:#6b7280;">لا توجد طلبات</td></tr>`;
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("تعذر تحميل الطلبات: " + e.message);
    }
}

function formatDate(v) {
    const d = new Date(v);
    return isNaN(d.getTime()) ? String(v || '') : d.toLocaleString('ar-EG');
}

function handleAuthError() {
    alert("انتهت الجلسة. سجّل الدخول مرة أخرى.");
    logoutAdmin();
}

async function saveSettings() {
    const body = {
        site_open: $("siteOpen").value === "true",
        work_hours: $("workHours").value.trim(),
        vodafone_wallet: adminConfig.vodafone_wallet || "01068571314",
        etisalat_wallet: adminConfig.etisalat_wallet || "01068571314",
        orange_wallet: adminConfig.orange_wallet || "01068571314",
        instapay_ipa: adminConfig.instapay_ipa || "ahmedsamy286@instapay",
        whatsapp_number: $("whatsappNumber").value.trim(),
        per_mille_cash_to_insta: Number($("perMilleCashToInsta").value),
        per_mille_insta_to_cash: Number($("perMilleInstaToCash").value),
        min_amount: Number($("minAmount").value),
        max_amount: Number($("maxAmount").value)
    };

    try {
        await apiFetch('/api/admin/config', {
            method: "PUT",
            headers: authHeaders(),
            body: JSON.stringify(body)
        });
        alert("✅ تم حفظ الإعدادات بنجاح");
        await loadAdminData();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر حفظ الإعدادات: " + e.message);
    }
}

async function addPaymentMethod() {
    const label = $("newMethodLabel").value.trim();
    const kind = $("newMethodKind").value;
    const method_key = $("newMethodKey").value.trim().toLowerCase();
    if (!label) {
        alert("أدخل اسم الوسيلة أولاً.");
        return;
    }
    try {
        await apiFetch('/api/admin/methods', {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ label, kind, method_key })
        });
        $("newMethodLabel").value = "";
        $("newMethodKey").value = "";
        alert("✅ تمت إضافة الوسيلة وستظهر في الموقع فورًا بعد تحديث الصفحة.");
        await loadMethods();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر إضافة الوسيلة: " + e.message);
    }
}

async function savePaymentMethod(id) {
    const label = $(`methodLabel-${id}`).value.trim();
    const sort_order = Number($(`methodOrder-${id}`).value || 0);
    const activeEl = $(`methodActive-${id}`);
    const body = { label, sort_order };
    if (activeEl) body.is_active = activeEl.value === "true";
    try {
        await apiFetch(`/api/admin/methods/${id}`, {
            method: "PATCH",
            headers: authHeaders(),
            body: JSON.stringify(body)
        });
        alert("✅ تم حفظ الوسيلة.");
        await loadMethods();
        await loadWallets();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر حفظ الوسيلة: " + e.message);
    }
}

async function addWalletAccount() {
    const provider = $("newWalletProvider").value;
    const account_type = $("newWalletAccountType").value;
    const account_value = $("newWalletValue").value.trim();
    const daily_limit = Number($("newWalletLimit").value || 60000);
    if (!account_value) {
        alert("⚠️ أدخل الرقم أو عنوان IPA أولاً.");
        return;
    }

    try {
        await apiFetch('/api/admin/wallets', {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ provider, account_type, account_value, daily_limit })
        });
        $("newWalletValue").value = "";
        alert("✅ تمت إضافة الحساب وسيظهر للعملاء فورًا.");
        await loadWallets();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر إضافة الحساب: " + e.message);
    }
}

async function saveWallet(id) {
    const account_value = $(`value-${id}`).value.trim();
    const daily_limit = Number($(`limit-${id}`).value);
    const account_type = $(`type-${id}`).value;
    const is_active = $(`active-${id}`).value === "true";
    if (!account_value) {
        alert("أدخل الرقم أو عنوان IPA أولاً.");
        return;
    }
    try {
        await apiFetch(`/api/admin/wallets/${id}`, {
            method: "PATCH",
            headers: authHeaders(),
            body: JSON.stringify({ account_value, daily_limit, is_active, account_type })
        });
        alert("✅ تم حفظ بيانات الحساب وستظهر التعديلات للعملاء فورًا.");
        await loadWallets();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر حفظ الحساب: " + e.message);
    }
}

async function resetWalletUsage(id) {
    if (!confirm("هل تريد تصفير الاستخدام اليومي لهذا الحساب؟")) return;
    try {
        await apiFetch(`/api/admin/wallets/${id}`, {
            method: "PATCH",
            headers: authHeaders(),
            body: JSON.stringify({ reset_used_today: true })
        });
        alert("✅ تم تصفير الاستخدام اليومي");
        await loadWallets();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر تصفير الاستخدام: " + e.message);
    }
}

async function updateOrderStatus(id) {
    const status = $(`st-${id}`).value;
    const admin_note = $(`note-${id}`).value.trim();
    try {
        await apiFetch(`/api/admin/orders/${id}`, {
            method: "PATCH",
            headers: authHeaders(),
            body: JSON.stringify({ status, admin_note })
        });
        alert("✅ تم تحديث حالة الطلب");
        await loadOrders();
    } catch (e) {
        if (String(e.message).includes('غير مصرح')) return handleAuthError();
        alert("⚠️ تعذر تحديث الحالة: " + e.message);
    }
}

window.loginAdmin = loginAdmin;
window.logoutAdmin = logoutAdmin;
window.saveSettings = saveSettings;
window.addWalletAccount = addWalletAccount;
window.addPaymentMethod = addPaymentMethod;
window.savePaymentMethod = savePaymentMethod;
window.updateOrderStatus = updateOrderStatus;
window.saveWallet = saveWallet;
window.resetWalletUsage = resetWalletUsage;
window.loadAdminData = loadAdminData;

if (adminToken) {
    showDashboard();
}
