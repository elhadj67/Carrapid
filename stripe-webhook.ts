// ============================================================
//  CAR RAPID RIDE — Webhook Stripe -> Supabase
//
//  checkout.session.completed -> reservation 'paye'   (place definitive)
//                                + e-mail de notification au gerant (Resend)
//                                + e-mail de confirmation au client (Resend)
//  checkout.session.expired   -> reservation 'expire' (place liberee tout de suite)
//  charge.refunded            -> reservation 'annule' (place liberee)
//
//  A deployer comme Edge Function Supabase, nom : "stripe-webhook"
//  Verify JWT : OFF  (Stripe n'envoie pas de JWT Supabase)
//
//  Secrets :
//    SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (fournis automatiquement par Supabase)
//    STRIPE_WEBHOOK_SECRET                    (whsec_... donne par Stripe)
//    RESEND_API_KEY, NOTIF_EMAIL              (notification e-mail)
//    NOTIF_FROM (optionnel)  ex. "Car Rapid Ride <reservations@carrapidride.com>"
//               par defaut onboarding@resend.dev, qui n'ecrit qu'a l'adresse
//               du compte Resend tant que le domaine n'est pas verifie.
//               OBLIGATOIRE pour l'e-mail client : sans lui, aucun e-mail client.
//    RDV_LIEU (optionnel)        lieu de rendez-vous, affiche dans l'e-mail client
//    RDV_AVANCE_MIN (optionnel)  ex. "15" : arriver 15 minutes avant le depart
//    CONTACT_EMAIL (optionnel)   adresse qui recoit les reponses des clients
//
//  Evenements a cocher cote Stripe :
//    checkout.session.completed, checkout.session.expired, charge.refunded
// ============================================================
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
// SUPABASE_SERVICE_ROLE_KEY est injecte automatiquement par Supabase.
// (L'ancien nom SUPABASE_SERVICE_ROLE n'existait pas : la fonction plantait au demarrage.)
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE")!;
const WEBHOOK_SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const NOTIF_EMAIL = Deno.env.get("NOTIF_EMAIL") ?? "";
const NOTIF_FROM = Deno.env.get("NOTIF_FROM") ?? "Car Rapid Ride <onboarding@resend.dev>";
const RDV_LIEU = Deno.env.get("RDV_LIEU") || "Place de l'Indépendance, Dakar-Plateau";
const RDV_AVANCE_MIN = Number(Deno.env.get("RDV_AVANCE_MIN") ?? "") || 0;
const CONTACT_EMAIL = Deno.env.get("CONTACT_EMAIL") || "contact@carrapidride.com";
const WHATSAPP = "33767953581"; // meme numero que la page de reservation
const TOLERANCE_S = 300; // rejette les messages de plus de 5 minutes (anti-rejeu)

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE);

serve(async (req) => {
  try {
    const signature = req.headers.get("stripe-signature") ?? "";
    const corps = await req.text();
    if (!await verifierStripe(corps, signature, WEBHOOK_SECRET)) {
      return new Response("Signature invalide", { status: 400 });
    }
    const evenement = JSON.parse(corps);
    const objet = evenement?.data?.object ?? {};
    const ref = objet.client_reference_id ?? objet.metadata?.ref ?? undefined;

    switch (evenement.type) {
      case "checkout.session.completed": {
        if (ref) {
          // .neq garde l'operation idempotente : si Stripe rejoue
          // l'evenement, le code promo n'est pas recompte et l'e-mail
          // n'est pas renvoye.
          const { data: lignes, error } = await supabase
            .from("reservations")
            .update({ statut: "paye" })
            .eq("ref", ref)
            .neq("statut", "paye")
            .select();
          if (error) throw error;
          if (lignes && lignes.length > 0) {
            try {
              await notifierGerant(lignes[0], objet);
            } catch (e) {
              // Un e-mail rate ne doit jamais faire echouer la confirmation du paiement.
              console.error("notification e-mail echouee:", e);
            }
            try {
              await confirmerClient(lignes[0], objet);
            } catch (e) {
              console.error("confirmation client echouee:", e);
            }
          }
        }
        break;
      }
      case "checkout.session.expired": {
        // Paiement non termine dans le delai : la place repart au pot commun.
        if (ref) {
          await supabase.from("reservations").update({ statut: "expire" })
            .eq("ref", ref).eq("statut", "en_attente");
        }
        break;
      }
      case "charge.refunded": {
        if (ref) {
          await supabase.from("reservations").update({ statut: "annule" }).eq("ref", ref);
        }
        break;
      }
    }
    return new Response("ok", { status: 200 });
  } catch (e) {
    console.error("webhook:", e);
    return new Response("Erreur", { status: 400 });
  }
});

// ------------------------------------------------------------
//  E-mail de notification au gerant (Resend)
// ------------------------------------------------------------
async function notifierGerant(r: Record<string, unknown>, session: Record<string, unknown>) {
  if (!RESEND_API_KEY || !NOTIF_EMAIL) {
    console.warn("RESEND_API_KEY ou NOTIF_EMAIL manquant : pas de notification.");
    return;
  }
  const creneau = r.creneau === "Matin" ? "Matin (9h)"
    : r.creneau === "Apres-midi" ? "Apres-midi (14h)" : String(r.creneau ?? "");
  const dateFr = r.date
    ? new Date(String(r.date) + "T12:00:00Z").toLocaleDateString("fr-FR",
        { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    : "";
  const paye = typeof session.amount_total === "number"
    ? (session.amount_total as number) / 100 : Number(r.montant ?? 0);
  const nb = (Number(r.adultes) || 0) + (Number(r.enfants) || 0);

  const lignes: [string, unknown][] = [
    ["Reference", r.ref],
    ["Depart", `${dateFr} - ${creneau}`],
    ["Passagers", `${r.adultes ?? 0} adulte(s), ${r.enfants ?? 0} enfant(s)`],
    ["Montant paye", paye.toFixed(2).replace(".", ",") + " EUR"],
    ["Code promo", r.promo || "-"],
    ["Nom", r.nom || "-"],
    ["E-mail", r.email || "-"],
    ["Telephone", r.tel || "-"],
  ];
  const html =
    `<h2 style="font-family:sans-serif;color:#1B3FAE">Nouvelle reservation payee</h2>` +
    `<table style="font-family:sans-serif;border-collapse:collapse">` +
    lignes.map(([k, v]) =>
      `<tr><td style="padding:6px 14px 6px 0;color:#666">${esc(k)}</td>` +
      `<td style="padding:6px 0"><b>${esc(v)}</b></td></tr>`).join("") +
    `</table>`;
  const text = lignes.map(([k, v]) => `${k} : ${v ?? ""}`).join("\n");

  await envoyerEmail({
    from: NOTIF_FROM,
    to: NOTIF_EMAIL.split(",").map((s) => s.trim()).filter(Boolean),
    reply_to: r.email ? String(r.email) : undefined,
    subject: `Nouvelle reservation ${r.ref} - ${r.date} ${r.creneau} - ${nb} pers.`,
    html,
    text,
  });
}

// ------------------------------------------------------------
//  E-mail de confirmation au client (Resend), en francais et en anglais
// ------------------------------------------------------------
async function confirmerClient(r: Record<string, unknown>, session: Record<string, unknown>) {
  const dest = String(r.email ?? "").trim();
  if (!RESEND_API_KEY || !dest) {
    console.warn("RESEND_API_KEY ou e-mail client manquant : pas de confirmation client.");
    return;
  }
  if (NOTIF_FROM.includes("@resend.dev")) {
    console.warn("NOTIF_FROM sans domaine verifie : pas de confirmation client.");
    return;
  }
  const matin = r.creneau === "Matin";
  const jour = (langue: string) =>
    new Date(String(r.date) + "T12:00:00Z").toLocaleDateString(langue,
      { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const ad = Number(r.adultes) || 0, en = Number(r.enfants) || 0;
  const pl = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`;
  const paye = typeof session.amount_total === "number"
    ? (session.amount_total as number) / 100 : Number(r.montant ?? 0);
  const min = RDV_AVANCE_MIN;

  const fr: [string, string][] = [
    ["Référence", String(r.ref ?? "")],
    ["Date", jour("fr-FR")],
    ["Départ", (matin ? "9h" : "14h") + " (heure de Dakar)"],
    ["Rendez-vous", RDV_LIEU + (min ? `, ${min} minutes avant le départ` : "")],
    ["Passagers", [ad && pl(ad, "adulte", "adultes"), en && pl(en, "enfant", "enfants")].filter(Boolean).join(", ")],
    ["Montant payé", paye.toFixed(2).replace(".", ",") + " €"],
  ];
  const an: [string, string][] = [
    ["Reference", String(r.ref ?? "")],
    ["Date", jour("en-GB")],
    ["Departure", (matin ? "9 am" : "2 pm") + " (Dakar time)"],
    ["Meeting point", RDV_LIEU + (min ? `, ${min} minutes before departure` : "")],
    ["Passengers", [ad && pl(ad, "adult", "adults"), en && pl(en, "child", "children")].filter(Boolean).join(", ")],
    ["Amount paid", "€" + paye.toFixed(2)],
  ];
  const lienWa = `https://wa.me/${WHATSAPP}?text=` +
    encodeURIComponent(`Bonjour, ma réservation Car Rapid Ride : ${r.ref}`);
  const tableau = (l: [string, string][]) =>
    `<table role="presentation" width="100%" style="border-collapse:collapse;margin:16px 0">` +
    l.map(([k, v]) =>
      `<tr><td style="padding:9px 12px 9px 0;border-bottom:1px solid #F3E7C6;color:#5d5a50;width:34%;vertical-align:top">${esc(k)}</td>` +
      `<td style="padding:9px 0;border-bottom:1px solid #F3E7C6;font-weight:bold">${esc(v)}</td></tr>`).join("") +
    `</table>`;
  const bouton = (t: string) =>
    `<p style="margin:20px 0"><a href="${esc(lienWa)}" style="display:inline-block;background:#1B3FAE;color:#ffffff;` +
    `text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:24px">${t}</a></p>`;
  const nom = String(r.nom ?? "").trim();

  const html =
    `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;background:#FBF3DE;font-family:Arial,Helvetica,sans-serif;color:#14181F;font-size:16px;line-height:1.5">` +
    `<div style="max-width:560px;margin:0 auto;padding:24px 14px">` +
    `<div style="background:#ffffff;border-radius:14px;padding:26px 24px;border-bottom:8px solid #FFC61A">` +
    `<p style="text-align:center;margin:0 0 14px"><img src="https://carrapidride.com/img/logo-email.png" width="130" alt="Car Rapid Ride"></p>` +
    `<h1 style="color:#1B3FAE;font-size:24px;line-height:1.25;margin:0 0 12px">Votre place est réservée !</h1>` +
    `<p style="margin:0">Bonjour${nom ? " " + esc(nom) : ""},<br>Merci pour votre réservation. Voici les informations de votre tour de Dakar en car rapide.</p>` +
    tableau(fr) +
    `<p style="margin:0">Le tour dure environ 4 h. Gardez votre référence : elle nous permet de vous retrouver le jour du départ.</p>` +
    bouton("Nous écrire sur WhatsApp") +
    `<p style="margin:0">Une question ou un empêchement ? Écrivez-nous sur WhatsApp ou répondez à cet e-mail.</p>` +
    `<div lang="en" style="margin-top:28px;padding-top:22px;border-top:3px solid #1B3FAE">` +
    `<h2 style="color:#1B3FAE;font-size:20px;margin:0 0 8px">Your seats are booked!</h2>` +
    `<p style="margin:0">Thank you for your booking. Here are the details of your tour of Dakar by car rapide.</p>` +
    tableau(an) +
    `<p style="margin:0">The tour lasts about 4 hours. Please keep your reference for the day. Any questions? Message us on WhatsApp or reply to this email.</p></div>` +
    `</div><p style="text-align:center;font-size:13px;color:#5d5a50;margin:16px 0 0">Car Rapid Ride by dd, Dakar<br>` +
    `+221 77 481 10 34 &middot; +33 7 67 95 35 81<br><a href="https://carrapidride.com" style="color:#1B3FAE">carrapidride.com</a></p>` +
    `</div></body></html>`;
  const bloc = (l: [string, string][]) => l.map(([k, v]) => `${k} : ${v}`).join("\n");
  const text =
    `Bonjour${nom ? " " + nom : ""},\n\nVotre place est réservée !\n\n${bloc(fr)}\n\n` +
    `Le tour dure environ 4 h. Gardez votre référence pour le jour du départ.\n` +
    `Une question ou un empêchement ? WhatsApp : ${lienWa}\n\n---\n\n` +
    `Your seats are booked!\n\n${bloc(an)}\n\nThe tour lasts about 4 hours. Please keep your reference for the day.\n\n` +
    `Car Rapid Ride by dd, Dakar - https://carrapidride.com`;

  await envoyerEmail({
    from: NOTIF_FROM,
    to: [dest],
    reply_to: CONTACT_EMAIL,
    subject: `Votre tour de Dakar est confirmé / Your booking is confirmed - ${r.ref}`,
    html,
    text,
  });
}

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

async function envoyerEmail(message: Record<string, unknown>) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(message),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

// ------------------------------------------------------------
//  Verification de la signature Stripe (HMAC-SHA256, sans SDK)
//  - controle l'anciennete du message (anti-rejeu)
//  - accepte plusieurs signatures v1 (rotation de secret)
//  - comparaison a temps constant
// ------------------------------------------------------------
async function verifierStripe(charge: string, entete: string, secret: string): Promise<boolean> {
  try {
    if (!entete || !secret) return false;
    let horodatage = "";
    const signatures: string[] = [];
    for (const bloc of entete.split(",")) {
      const sep = bloc.indexOf("=");
      if (sep < 0) continue;
      const cle = bloc.slice(0, sep).trim();
      const valeur = bloc.slice(sep + 1).trim();
      if (cle === "t") horodatage = valeur;
      else if (cle === "v1") signatures.push(valeur);
    }
    if (!horodatage || signatures.length === 0) return false;
    const age = Math.abs(Math.floor(Date.now() / 1000) - Number(horodatage));
    if (!Number.isFinite(age) || age > TOLERANCE_S) return false;
    const enc = new TextEncoder();
    const cle = await crypto.subtle.importKey("raw", enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const brut = await crypto.subtle.sign("HMAC", cle, enc.encode(`${horodatage}.${charge}`));
    const attendu = Array.from(new Uint8Array(brut)).map((b) => b.toString(16).padStart(2, "0")).join("");
    return signatures.some((s) => egalConstant(s, attendu));
  } catch {
    return false;
  }
}

function egalConstant(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
