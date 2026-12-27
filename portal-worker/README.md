# Here News business portal

The page at **herenews.net/portal/** lets businesses on a paid plan sign in with
their email and update their own listing: description, hours, phone and links,
logo, cover photo, photo gallery and menu. This folder is the small server
behind it, a Cloudflare Worker.

How it keeps listings separate:

- Owners sign in with a 6-digit code sent to their email. There are no passwords.
- Here News staff decide which email can edit which business, on the portal page itself.
- Every request is checked on the server. An owner can't read, change or upload
  to another business, even by editing the page's code.
- Owners can't change the business name, plan, billing, category, search
  keywords, reader offers or "Show on the site". Those stay in the editor.
- Listings on "Free listing (not paying)", or hidden from the site, can't be
  edited by their owners.
- Owners' email addresses are stored only on Cloudflare, never in this public
  repository. Changes are saved as "Here News business portal".
- Changes go live straight away. The site rebuilds in about two minutes.

Menus can be typed, uploaded as photos or PDFs, or both. When a menu is
uploaded, Claude reads its dishes and prices and translates the names into
Arabic. The page shows the menu as uploaded, and search finds the dishes in
English and Arabic. The owner can also turn the text that was read into their
typed menu with one click. A typed menu is translated into Arabic for search
too.

The menu section is only for restaurants and cafés (business type "Restaurants & Cafés"). Every other business gets the same section as **Flyers, weekly ads & coupons**, for weekly ads, coupon books and mailers. Their offers are read for search in the same way, and the business page shows them under "Offers & coupons".

## Setting it up (once)

Everything goes into **GitHub → this repository → Settings → Secrets and
variables → Actions → New repository secret**. Never paste these keys anywhere else.

1. **Cloudflare.** Create a free account at cloudflare.com.
   - Copy your **Account ID** (Workers & Pages → Overview, right-hand side) into a secret named `CLOUDFLARE_ACCOUNT_ID`.
   - Create an API token at My Profile → API Tokens → Create Token, using the **"Edit Cloudflare Workers"** template. Save it as `CLOUDFLARE_API_TOKEN`.
2. **GitHub access for the portal.** In GitHub: your picture → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   - Repository access: **Only select repositories**, choose `herenews-site`.
   - Permissions: **Contents: Read and write**. Nothing else.
   - Choose an expiry of up to a year and put a reminder in your calendar to renew it.
   - Save it as `PORTAL_GITHUB_TOKEN`.
3. **Sign-in emails.** Create an account at resend.com.
   - Add the domain `herenews.net` and add the DNS records Resend shows, wherever the domain's DNS is managed.
   - When the domain shows as verified, create an API key with "Sending access" and save it as `RESEND_API_KEY`.
4. **Menu reading.** At platform.claude.com, create an API key and save it as `ANTHROPIC_API_KEY`.
   - The portal uses Claude Opus 5.6, which needs the organization's default 30-day data retention (not zero data retention).
   - Reading one menu photo costs a few cents.
   - Without this key the portal still works; uploaded menus are shown but not read for search.
5. **Staff.** Save the emails of the Here News people who manage the portal, separated by commas, as `PORTAL_ADMIN_EMAILS`. They can give owners access and edit any listing.
6. **Deploy.**
   - Go to **Actions → Deploy business portal → Run workflow**.
   - When it finishes, open the run's "Deploy" step and copy the address it prints, like `https://herenews-portal.<your-name>.workers.dev`.
7. **Switch it on.** In the editor: **Site Settings → Business portal**. Paste that address into **Portal server address**, add a contact email if you like, and publish.

After that, the workflow redeploys the server whenever this folder changes.

## Giving a business access

1. Go to herenews.net/portal/ and sign in with a staff email.
2. Under **Business owners**, enter the owner's email, choose their business and click **Give access**.
3. Tell the owner to sign in at herenews.net/portal/ with that email.

To take access away, click **Remove** next to their name. It takes effect straight away.

## Limits

- Photos: JPG, PNG or WebP, shrunk in the browser before uploading.
- Menus: JPG, PNG, WebP or PDF up to 15 MB.
- Up to 12 gallery photos and 10 menu files.
- Up to 40 menu readings per business per day.
- Cloudflare's free Workers plan allows 100,000 requests a day, which is plenty. If large PDF menus fail to upload, switch the account to the Workers Paid plan ($5 a month), which allows more processing time per request.

## For developers

```
cd portal-worker
npm install
npm test        # runs the Worker against fake GitHub, email and Claude services
npx wrangler dev
```

For `wrangler dev`, put local settings in `.dev.vars`, which isn't committed. `GITHUB_API`, `RESEND_API` and `ANTHROPIC_BASE_URL` point the Worker at test servers.

## Changes made in the portal and the editor

The portal saves straight to the live listing file, which is the same file the
editor (Decap CMS) opens, so the editor always shows what owners saved.

With the editorial workflow, an edit saved in the editor but not yet published
is a draft on its own branch (`cms/businesses/<slug>`), and publishing it writes
the draft's whole file over the live one. So when an owner saves, the portal
also applies the same changes to that draft, if there is one. The editor then
shows the owner's changes in the draft too, and publishing the draft doesn't
undo them. Fields the owner didn't change keep the draft's version. If both
changed the same field, the owner's later save wins.

Menu and offers sections can have a "Valid until" date. The site rebuilds every
night and stops showing a section the day after that date.
