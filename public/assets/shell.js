// ============================================================
// Pharma Fad — shell partagé des 4 espaces (aucune dépendance)
// ============================================================
(function (g) {
  // ---- API avec session cookie
  g.api = async function (path, opts = {}) {
    const res = await fetch("/api" + path, {
      method: opts.method || (opts.body ? "POST" : "GET"),
      headers: opts.body ? { "content-type": "application/json" } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
    let data = null;
    try { data = await res.json(); } catch { /* réponse non JSON */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || "Erreur " + res.status);
      err.status = res.status;
      throw err;
    }
    return data;
  };

  // ---- toasts
  let toastBox = null;
  g.toast = function (msg, kind) {
    if (!toastBox) { toastBox = document.createElement("div"); toastBox.id = "pf-toast"; document.body.appendChild(toastBox); }
    const el = document.createElement("div");
    el.className = "pf-toast-item " + (kind || "");
    el.textContent = msg;
    toastBox.appendChild(el);
    requestAnimationFrame(() => el.classList.add("show"));
    setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 250); }, 3600);
  };

  // ---- modal de confirmation
  g.confirmDialog = function (title, text, opts = {}) {
    return new Promise((resolve) => {
      const back = document.createElement("div");
      back.className = "pf-modal-back";
      back.innerHTML = `<div class="pf-modal"><h3></h3><p class="muted small"></p>
        <div class="pf-row no-stretch" style="justify-content:flex-end;gap:8px">
          <button class="btn btn-ghost btn-sm" data-a="no">Annuler</button>
          <button class="btn ${opts.danger ? "btn-danger" : "btn-primary"} btn-sm" data-a="yes"></button>
        </div></div>`;
      back.querySelector("h3").textContent = title;
      back.querySelector("p").textContent = text || "";
      back.querySelector("[data-a=yes]").textContent = opts.okLabel || "Confirmer";
      const close = (v) => { back.remove(); resolve(v); };
      back.querySelector("[data-a=no]").onclick = () => close(false);
      back.querySelector("[data-a=yes]").onclick = () => close(true);
      document.body.appendChild(back);
    });
  };

  // ---- formats
  g.fmtFcfa = function (n) { return new Intl.NumberFormat("fr-FR").format(Math.round(n || 0)) + " FCFA"; };
  g.fmtDateTime = function (s) {
    if (!s) return "—";
    const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
    return d.toLocaleDateString("fr-FR") + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  };

  // ---- badges de statut
  const STATUS_LABEL = {
    pending: "En attente", accepted: "Acceptée", rejected: "Refusée", clarification: "À clarifier",
    preparing: "En préparation", ready: "Prête", in_delivery: "En livraison", delivered: "Livrée", cancelled: "Annulée",
    uploaded: "Téléversée", analyzed: "Analysée", attached: "Liée à une commande",
    assigned: "Assignée", picked_up: "Récupérée", in_transit: "En route", failed: "Échec",
    verified: "Vérifiée", suspended: "Suspendue", available: "Disponible", busy: "En mission", offline: "Hors ligne",
    paid: "Payée", unpaid: "Non payée", refunded: "Remboursée", otc: "Sans ordonnance", prescription: "Ordonnance obligatoire",
  };
  g.statusBadge = function (s) {
    if (!s) return '<span class="badge neutral">—</span>';
    const kind = { delivered: "ok", verified: "ok", paid: "ok", accepted: "ok", ready: "ok", available: "ok",
      pending: "warn", uploaded: "warn", preparing: "info", in_delivery: "info", assigned: "info", picked_up: "info", in_transit: "info",
      rejected: "err", cancelled: "err", failed: "err", suspended: "err", unpaid: "warn", clarification: "warn" }[s] || "neutral";
    return '<span class="badge ' + kind + '">' + (STATUS_LABEL[s] || s) + "</span>";
  };

  // ---- icônes (sprite minimal, ligne continue)
  const PATHS = {
    pill: 'M4.5 9.5a5 5 0 0 1 7-7l5 5a5 5 0 0 1-7 7l-5-5zm3.5 0 3.5-3.5',
    scan: 'M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M7 12h10',
    cart: 'M3 4h2l2.4 12h11L21 8H7M10 20a1 1 0 1 0 0-.1M17 20a1 1 0 1 0 0-.1',
    home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1v-8z',
    orders: 'M7 4h10a1 1 0 0 1 1 1v15l-3-2-3 2-3-2-3 2V5a1 1 0 0 1 1-1zM9 9h6M9 13h4',
    bike: 'M5 18a3 3 0 1 1 3-3m8-8h3l2 5M13 7h3l2 5m-13 6 6-8h4m-10 8a3 3 0 1 0 3-3m9 3a3 3 0 1 0-2.9-3',
    shield: 'M12 3l8 3v6c0 4.4-3.2 8.1-8 9-4.8-.9-8-4.6-8-9V6l8-3zm-2.5 9 2 2 4-4.5',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9c1.5-3.5 4.4-5 8-5s6.5 1.5 8 5',
    truck: 'M3 7h11v9H3zM14 10h4l3 3v3h-7zM7 19a1.5 1.5 0 1 0 0-.1M17 19a1.5 1.5 0 1 0 0-.1',
    chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm10 3-6-6',
    camera: 'M4 8h3l2-2h6l2 2h3v11H4V8zm8 8a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    check: 'M4 12.5 9.5 18 20 6.5',
    x: 'M6 6l12 12M18 6 6 18',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8-3a8 8 0 0 1-.3 2.1l2 1.6-2 3.4-2.4-1a8 8 0 0 1-1.8 1l-.4 2.5h-4l-.4-2.5a8 8 0 0 1-1.8-1l-2.4 1-2-3.4 2-1.6A8 8 0 0 1 4 12',
    doc: 'M6 3h8l4 4v14H6V3zm8 0v5h5M9 13h6M9 17h6',
    logout: 'M9 4H5v16h4M14 8l4 4-4 4M8 12h10',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-13v5l3.5 2',
    plus: 'M12 5v14M5 12h14',
    refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4',
    bell: 'M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6zM10 20a2 2 0 0 0 4 0',
    pin: 'M12 21s-6-5.5-6-10a6 6 0 1 1 12 0c0 4.5-6 10-6 10zm0-8.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  };
  g.icon = function (name, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 18) + '" height="' + (size || 18) + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (PATHS[name] || PATHS.pill) + '"/></svg>';
  };

  // ---- garde-fou : chaque espace embarque son propre écran de connexion
  g.requireAuth = async function (roles) {
    let me = { user: null };
    try { me = await g.api("/auth/me"); } catch { /* réseau : écran de connexion local */ }
    if (me && me.user) {
      if (roles && roles.length && !roles.some((r) => me.user.roles.includes(r))) {
        document.body.innerHTML = '<div class="pf-main" style="padding-top:8vh"><div class="pf-card"><h2>Accès refusé</h2><p class="muted small">Votre compte n\'a pas le rôle requis pour cet espace. L\'administration Green Fad rattache les professionnels (pharmaciens, livreurs) après vérification des justificatifs.</p><a class="btn btn-ghost btn-sm" href="/">Retour au portail</a></div></div>';
        return null;
      }
      return me.user;
    }
    const authBox = document.getElementById("auth");
    if (!authBox) { location.replace("/"); return null; }
    authBox.classList.remove("pf-hidden");
    const get = (id) => authBox.querySelector("#" + id);
    const submit = async () => {
      const btn = get("lg-in");
      btn.disabled = true;
      try {
        await g.api("/auth/login", { body: { email: get("lg-email").value, password: get("lg-pass").value } });
        location.reload();
      } catch (e) { g.toast(e.message, "err"); btn.disabled = false; }
    };
    get("lg-in").onclick = submit;
    authBox.querySelectorAll("#lg-pass").forEach((i) => (i.onkeydown = (e) => { if (e.key === "Enter") submit(); }));
    // inscription (grand public) si l'espace la propose
    const rgBtn = get("rg-in");
    if (rgBtn) rgBtn.onclick = async () => {
      rgBtn.disabled = true;
      try {
        await g.api("/auth/register", { body: { fullName: get("rg-name").value, email: get("rg-email").value, password: get("rg-pass").value, phone: (get("rg-phone") || {}).value } });
        location.reload();
      } catch (e) { g.toast(e.message, "err"); rgBtn.disabled = false; }
    };
    return null;
  };
})(window);
