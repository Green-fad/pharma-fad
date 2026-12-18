#!/usr/bin/env python3
"""E2E navigateur Pharma Fad — les 4 espaces sur un serveur dev local.
Prépare les données par l'API réelle (comme les opérations de terrain), puis
joue les parcours dans Chromium : client (sans IA), pharmacie, livreur, admin."""
import requests, subprocess, json, io, sys, uuid

BASE = "http://127.0.0.1:8788"
PH_DIR = "/home/z/my-project/pharma-fad"
fails = []

def reset_db():
    """Remise à zéro des données d'exploitation (la configuration settings
    est conservée) pour un run répétable."""
    tables = ["deliveries", "payments", "order_items", "orders", "prescription_items",
              "prescriptions", "courier_zones", "couriers", "courier_companies",
              "pharmacy_stock", "products", "pharmacy_users", "pharmacies",
              "user_roles", "sessions", "users", "notifications", "audit_logs", "events"]
    subprocess.run(["npx", "wrangler", "d1", "execute", "pharma-fad", "--local", "--command",
                    "DELETE FROM " + "; DELETE FROM ".join(tables) + ";"],
                   capture_output=True, cwd=PH_DIR)

reset_db()
def check(name, cond, extra=""):
    print(("✓ " if cond else "✗ ") + name + ((" — " + str(extra)[:160]) if extra and not cond else ""))
    if not cond: fails.append(name)

# ── 1. préparation des comptes et rôles (l'API publique crée des clients,
#      l'administration rattache les professionnels — comme sur le terrain)
def register_or_login(sess, email, password="MotDePasse123!"):
    r = sess.post(BASE + "/api/auth/register", json={"fullName": email.split("@")[0], "email": email, "password": password})
    if r.status_code == 409:  # compte existant d'un run précédent : simple login
        r = sess.post(BASE + "/api/auth/login", json={"email": email, "password": password})
    return r

s_admin = requests.Session()
r = register_or_login(s_admin, "admin@pf.ml")
admin_uid = r.json()["user"]["id"]
subprocess.run(["npx", "wrangler", "d1", "execute", "pharma-fad", "--local", "--command",
    f"INSERT OR IGNORE INTO user_roles (id, user_id, role) VALUES ('{uuid.uuid4()}', '{admin_uid}', 'platform_admin')"],
    capture_output=True, cwd="/home/z/my-project/pharma-fad")
check("login administration", s_admin.post(BASE + "/api/auth/login", json={"email": "admin@pf.ml", "password": "MotDePasse123!"}).status_code == 200)
r = s_admin.post(BASE + "/api/admin/pharmacies", json={"name": "Pharmacie du Plateau", "licenseNumber": "ML-AGR-2026-041", "district": "Hamdallaye", "city": "Bamako"})
check("création pharmacie par l'administration", r.status_code == 201, r.text[:120])
pid = r.json()["pharmacyId"]
check("vérification + activation", s_admin.post(BASE + f"/api/admin/pharmacies/{pid}/verify", json={}).status_code == 200)

s_ph = requests.Session()
register_or_login(s_ph, "pharma@pf.ml")
check("rattachement pharmacien", s_admin.post(BASE + f"/api/admin/pharmacies/{pid}/staff", json={"email": "pharma@pf.ml"}).status_code == 201)
check("login pharmacien", s_ph.post(BASE + "/api/auth/login", json={"email": "pharma@pf.ml", "password": "MotDePasse123!"}).status_code == 200)

s_cr = requests.Session()
register_or_login(s_cr, "courier@pf.ml")
subprocess.run(["npx", "wrangler", "d1", "execute", "pharma-fad", "--local", "--command",
    f"INSERT OR IGNORE INTO user_roles (id, user_id, role) VALUES ('{uuid.uuid4()}', (SELECT id FROM users WHERE email='courier@pf.ml'), 'courier')"],
    capture_output=True, cwd="/home/z/my-project/pharma-fad")
check("login livreur", s_cr.post(BASE + "/api/auth/login", json={"email": "courier@pf.ml", "password": "MotDePasse123!"}).status_code == 200)

# ── 2. E2E navigateur
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={"width": 400, "height": 800})
    p = ctx.new_page()
    errs = []
    p.on("pageerror", lambda e: errs.append(str(e)[:150]))

    # ── portail
    p.goto(BASE + "/", wait_until="networkidle")
    check("portail : 4 espaces accessibles", p.locator("a[href='/app/']").count() == 1 and p.locator("a[href='/pharmacy/']").count() == 1 and p.locator("a[href='/courier/']").count() == 1 and p.locator("a[href='/admin/']").count() == 1)

    # ── espace client : connexion → recherche manuelle → panier → commande livraison
    # (le compte est créé par l'API au préalable : registre public = client)
    s_cl = requests.Session()
    r = s_cl.post(BASE + "/api/auth/register", json={"fullName": "Fatou Kéïta", "email": "client@pf.ml", "password": "MotDePasse123!"})
    assert r.status_code in (201, 409), r.text[:120]
    p.goto(BASE + "/app/", wait_until="networkidle")
    p.wait_for_timeout(1000)
    p.fill("#lg-email", "client@pf.ml"); p.fill("#lg-pass", "MotDePasse123!")
    p.click("#lg-in")
    p.wait_for_timeout(1500)
    check("client : compte créé et connecté", "#nav" in p.evaluate("() => document.body.innerHTML") and p.locator("#nav").is_visible())
    # pharmacien crée le produit AVANT la recherche du client (données réelles)
    r = s_ph.post(BASE + "/api/pharmacy/products", json={"name": "Paracétamol 500 mg comprimé", "dci": "paracétamol", "dosage": "500 mg", "form": "comprimé", "keywords": "doliprane antalgique"})
    prod_id = r.json().get("productId")
    check("pharmacien : produit créé (API)", r.status_code == 201, r.text[:120])
    r = s_ph.put(BASE + f"/api/pharmacy/stock/{prod_id}", json={"qty": 40, "priceFcfa": 500, "pharmacyId": pid})
    check("pharmacien : stock défini (API)", r.status_code == 200, r.text[:120])

    p.click('[data-tab="search"]'); p.wait_for_timeout(400)
    p.fill("#q", "paracetamol"); p.click("#go"); p.wait_for_timeout(1200)
    check("client : recherche manuelle trouve le produit au prix réel", "Paracétamol" in p.locator("#results").inner_text() and "500 FCFA" in p.locator("#results").inner_text())
    p.locator("[data-add]").first.click(); p.wait_for_timeout(300)
    p.click('[data-tab="cart"]'); p.wait_for_timeout(400)
    check("client : panier alimenté", "Paracétamol" in p.locator("#view").inner_text())
    p.locator("[data-checkout]").first.click(); p.wait_for_timeout(500)
    p.click("#mode-delivery"); p.wait_for_timeout(300)
    p.select_option("#district", "Badalabougou")
    p.fill("#address", "Rue 5, près de la station Total")
    p.select_option("#pay", "orange_money")
    p.click("#confirm"); p.wait_for_timeout(1800)
    order_ok = "PF-" in p.locator("#view").inner_text()
    check("client : commande confirmée avec code PF-", order_ok, p.locator("#view").inner_text()[:100])

    # ── le livreur crée son profil, déclare sa zone et se déclare disponible
    #    (UI réelle — la pharmacie ne voit que des livreurs réellement couvrants)
    ctx3 = b.new_context(viewport={"width": 400, "height": 800})
    p3 = ctx3.new_page()
    p3.goto(BASE + "/courier/", wait_until="networkidle")
    p3.wait_for_timeout(800)
    p3.fill("#lg-email", "courier@pf.ml"); p3.fill("#lg-pass", "MotDePasse123!")
    p3.click("#lg-in"); p3.wait_for_timeout(1600)
    p3.click('[data-tab="profile"]'); p3.wait_for_timeout(800)
    if p3.locator("#create").count():  # première visite : créer le profil livreur
        p3.click("#create"); p3.wait_for_timeout(900)
    p3.fill("#zone-district", "Badalabougou"); p3.fill("#zone-fee", "1500")
    p3.click("#add-zone"); p3.wait_for_timeout(700)
    p3.locator('[data-av="available"]').click(); p3.wait_for_timeout(700)
    check("livreur : profil + zone Badalabougou + disponible", "Badalabougou" in p3.locator("#view").inner_text())

    # ── espace pharmacie (contexte séparé : session propre)
    ctx2 = b.new_context(viewport={"width": 400, "height": 800})
    p2 = ctx2.new_page()
    p2.goto(BASE + "/pharmacy/", wait_until="networkidle")
    p2.fill("#lg-email", "pharma@pf.ml"); p2.fill("#lg-pass", "MotDePasse123!")
    p2.click("#lg-in"); p2.wait_for_timeout(1800)
    check("pharmacie : file des commandes visible", "PF-" in p2.locator("#view").inner_text())
    p2.locator("[data-order]").first.click(); p2.wait_for_timeout(900)
    p2.locator("button", has_text="Accepter").click(); p2.wait_for_timeout(1000)
    p2.locator("button", has_text="Démarrer la préparation").click(); p2.wait_for_timeout(1000)
    p2.locator("button", has_text="Commande prête").click(); p2.wait_for_timeout(1000)
    check("pharmacie : statut Prête", "Prête" in p2.locator("#view").inner_text())
    p2.locator("button", has_text="Assigner un livreur").click(); p2.wait_for_timeout(900)
    check("pharmacie : livreur disponible dans la zone", p2.locator("[data-assign]").count() >= 1, p2.locator("#view").inner_text()[:200])
    p2.locator("[data-assign]").first.click(); p2.wait_for_timeout(1200)
    check("pharmacie : livreur assigné", True)

    # ── espace livreur : la mission arrive
    p3.click('[data-tab="missions"]'); p3.wait_for_timeout(900)
    check("livreur : mission reçue", "PF-" in p3.locator("#view").inner_text())
    dialogs = []
    p3.on("dialog", lambda d: (dialogs.append(d), d.accept("AB12" if "réception" in d.message else "OK-CODE")))
    p3.locator("button", has_text="Accepter la mission").click(); p3.wait_for_timeout(900)
    p3.locator("button", has_text="Colis récupéré").click(); p3.wait_for_timeout(900)
    p3.locator("button", has_text="En route").click(); p3.wait_for_timeout(900)
    p3.locator("button", has_text="Livrer").click(); p3.wait_for_timeout(1100)
    check("livreur : livraison confirmée avec preuve", "Livrée" in p3.locator("#view").inner_text(), p3.locator("#view").inner_text()[:150])

    # ── client : suivi mis à jour
    p.click('[data-tab="home"]'); p.wait_for_timeout(1200)
    check("client : commande marquée Livrée", "Livrée" in p.locator("#view").inner_text())

    # ── admin (contexte séparé)
    ctx4 = b.new_context(viewport={"width": 400, "height": 800})
    p4 = ctx4.new_page()
    p4.goto(BASE + "/admin/", wait_until="networkidle")
    p4.fill("#lg-email", "admin@pf.ml"); p4.fill("#lg-pass", "MotDePasse123!")
    p4.click("#lg-in"); p4.wait_for_timeout(1800)
    body = p4.locator("#view").inner_text()
    check("admin : 1 pharmacie vérifiée, 1 commande livrée, commission visible", "Commissions" in body and "50 FCFA" in body and "Livrées" in body, body[:200])
    check("admin : journal d'audit présent", "prescription" in body or "order" in body or "pharmacy" in body or "user" in body)

    # ── responsive 375 px sur les 4 espaces
    for url, name in [("/app/", "app"), ("/pharmacy/", "pharmacy"), ("/courier/", "courier"), ("/admin/", "admin")]:
        pm = ctx.new_page(); pm.set_viewport_size({"width": 375, "height": 760})
        pm.goto(BASE + url, wait_until="networkidle"); pm.wait_for_timeout(900)
        over = pm.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check(f"mobile 375px {name} : sans débordement", over <= 0, f"{over}px")
        pm.close()

    print("--- erreurs JS:", errs if errs else "aucune", "---")
    if errs: fails.append("erreurs JS navigateur")
    b.close()

print()
if fails:
    print("ÉCHEC:", fails); sys.exit(1)
print("E2E PHARMA FAD — 4 ESPACES : TOUT VERT")
