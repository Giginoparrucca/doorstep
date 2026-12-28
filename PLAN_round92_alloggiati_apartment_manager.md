# Round 92 — Alloggiati «Gestore di Appartamenti» accounts are sent automatically

**Confirmed by Daniele on 28 December 2026** («Confirm Round 92»). Written 28 December 2026 at Daniele's request («plan the apartment manager round»), after Villa Center's first automatic send failed.

## Why

The police portal (Alloggiati Web) has two kinds of account:
- a **structure** account (hotel, B&B, one property), which WelcomeBnB supports;
- an **apartment-manager** account («Gestore di Appartamenti»), for someone who lets one or more flats. Each flat is registered on the portal and has a number (`IdAppartamento`).

An apartment-manager account must use the portal's apartment commands: `GestioneAppartamenti_Test` / `GestioneAppartamenti_Send`, which take the flat's number. WelcomeBnB only uses the standard `Test` / `Send` (`api/_alloggiati-soap.js`), so the portal refuses every request with error 10, «Utente Gestore di Appartamenti, Utilizzare i metodi appropriati».

Seen on 28 December 2026 at Villa Center: its first two guests (one-night stay, booking VIL-QQSDPM) could not be sent. The system retried every ten minutes, and the console showed a technical message («Portal row count does not match the submitted batch»). The host had to file by hand. No other property has this account type today, but any new apartment host may.

The portal specification is already in the repository (`docs/alloggiati.wsdl`). It also has:
- `Tabella` with `ListaAppartamenti`: a read-only list of the account's flats and their numbers;
- `GestioneAppartamenti_AggiungiAppartamento` / `DisabilitaAppartamento`: add or disable a flat.

## What changes

1. **The account type is recognised.**
   - When the host saves or checks their Alloggiati credentials, WelcomeBnB reads the account's flat list (`ListaAppartamenti`, read-only).
   - A non-empty list, or error 10, means an apartment-manager account.
2. **The host picks the flat.**
   - In Settings → Alloggiati, the host chooses which portal flat this property is, from that list.
   - For properties with rooms, each room can point at its own flat; by default it uses the property's.
   - WelcomeBnB never adds or disables flats on the portal; the host does that on the portal.
3. **Sending uses the right commands.**
   - Automatic and manual sends from an apartment-manager account use `GestioneAppartamenti_Test` then `GestioneAppartamenti_Send`, with the flat's number.
   - Everything else stays the same: the same 168-character record, the same checks before sending, the same evidence log and send claim (Round 85), group integrity and the party wait.
   - Receipts (`Ricevuta`) are checked for this account type too.
4. **Clear messages instead of retries.**
   - Error 10 is recognised. The guests are not retried every ten minutes; they are marked «Account Gestore di Appartamenti: scegli l'appartamento in Impostazioni».
   - The host gets one alert, and the console shows that sentence instead of the technical one.
   - When no flat is chosen, the console says so before any send is attempted.

## Does not touch

- Structure accounts: their calls and records are byte-identical (golden files).
- The .txt export for manual upload; ISTAT/regional statistics; tourist tax.
- Adding or disabling flats on the portal.
- Turismatica / SPID: no automation.

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Recognise and explain | Error 10 recognised in `api/_alloggiati-soap.js` / `api/alloggiati.js`: no ten-minute retries, one clear code and alert, plain console text (IT/EN). Read-only `ListaAppartamenti` call (parsed from a synthetic response). | Fictional SOAP responses for error 10 and the flat list; the tick stops retrying; the console wording; structure accounts unchanged (golden files). |
| 2 — Store the flat | Migration: `properties.alloggiati_apartment_id` and `property_rooms.alloggiati_apartment_id` (nullable integers, owner-only RLS like the neighbouring columns), plus the account kind on the credentials row. Settings picker from the flat list. | PGlite migration test (types, RLS, idempotent); schema-drift live test after Daniele's «ready» for `apply_migration`; picker browser test. |
| 3 — Send with the apartment commands | `GestioneAppartamenti_Test` / `_Send` with `IdAppartamento` for apartment accounts, chosen per row (room flat, else property flat). Manual «Invia», automatic send and receipts. A batch never mixes two flats. | Offline SOAP tests (envelope, `IdAppartamento`, per-room split, evidence and claim unchanged); structure-account golden files byte-identical. |
| 4 — Real check and close | With the host's consent, one real `GestioneAppartamenti_Test` (validation only, files nothing) for Villa Center's next guests; then the first real automatic send, watched. Full suite, CI, deploy, live smoke, CHANGELOG. | Real Test result recorded (no personal data in public text); first real send `filed` with a receipt. |

## Anything Daniele needs to do

- **Confirm this Round.**
- **Say «ready»** before the Phase 2 migration is applied to production.
- **Villa Center's host:** consent to the real portal check in Phase 4, and make sure the flat exists on the Alloggiati portal. The host picks it in Settings once Phase 2 is live.
- **Until Phase 3 is live,** Villa Center's guests must be filed by hand on the Alloggiati Web site.

## Risks

- **Real police data.** Phases 1–3 are tested offline only. Phase 4's first real call is a Test, which files nothing.
- **Record format.** The specification has no example of apartment-command records. We assume the same 168-character record with the flat number passed separately; that is the per-flat command's signature. Phase 4's real Test confirms it before any send. If the portal wants the «file unico» format instead (flat number inside each record), Phase 3 switches to `GestioneAppartamenti_FileUnico_*`, and the plan is updated and recapped to Daniele.
