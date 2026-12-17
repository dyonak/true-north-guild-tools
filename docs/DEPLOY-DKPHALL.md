# Turning on dkphall.com

This guide switches a running True North install into DKPHall mode: dkphall.com
becomes the landing page and the one place people log in, guilds get
`<slug>.dkphall.com`, and truenorth.page keeps serving True North.

Do the steps in order. Until step 5 nothing changes for True North users.

## 1. Cloudflare DNS

In the Cloudflare dashboard for dkphall.com, DNS > Records:

| Type | Name | Content | Proxy |
| --- | --- | --- | --- |
| A | `dkphall.com` (`@`) | your server's public IP | Proxied (orange cloud) |
| A | `*` | your server's public IP | Proxied |
| A | `www` | your server's public IP | Proxied |

The wildcard covers every guild subdomain (truenorth.dkphall.com,
fuse.dkphall.com, ...). Cloudflare's free Universal SSL covers `dkphall.com`
and `*.dkphall.com`, one level deep, which is all guild sites need.

SSL/TLS > Overview: set the mode to **Full (strict)**.

truenorth.page is not touched. Its DNS and nginx block stay as they are.

## 2. Cloudflare Origin certificate

SSL/TLS > Origin Server > Create Certificate:

- Let Cloudflare generate a private key (RSA is fine).
- Hostnames: `dkphall.com` and `*.dkphall.com`.
- Validity: 15 years.

Save the two blocks on the server:

```sh
sudo mkdir -p /etc/ssl/dkphall
sudo nano /etc/ssl/dkphall/origin.pem   # paste "Origin Certificate"
sudo nano /etc/ssl/dkphall/origin.key   # paste "Private Key"
sudo chmod 600 /etc/ssl/dkphall/origin.key
```

Browsers only ever see Cloudflare's certificate; this one secures the hop from
Cloudflare to your server.

## 3. nginx

Add `/etc/nginx/sites-available/dkphall` (the web container listens on
port 3000; change it if you set `WEB_PORT`):

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name dkphall.com www.dkphall.com *.dkphall.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name dkphall.com www.dkphall.com *.dkphall.com;

    ssl_certificate     /etc/ssl/dkphall/origin.pem;
    ssl_certificate_key /etc/ssl/dkphall/origin.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

The app decides which guild to show from the Host header, so
`proxy_set_header Host $host;` is required. Check that the existing
truenorth.page block has it too; add it if not.

If your nginx is older than 1.25, replace `http2 on;` with
`listen 443 ssl http2;`.

```sh
sudo ln -s /etc/nginx/sites-available/dkphall /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

Your other sites are unaffected: nginx picks the block by `server_name`.

## 4. Discord redirect

In the Discord Developer Portal, your application > OAuth2 > Redirects, add:

```
https://dkphall.com/api/auth/callback/discord
```

Keep the truenorth.page redirect too: truenorth.page logs in on its own
address (its `guild_domains` row has `direct_login`, set automatically for the
domain in `web.url`), so True North members never pass through dkphall.com.
Guild subdomains log in through dkphall.com. Another custom domain can log in
directly only once its callback is added here and its `direct_login` is set;
Discord allows only a handful of redirects per app.

The proxy must send `X-Forwarded-Proto: https` (Nginx Proxy Manager does), or
Discord gets an http:// redirect address and refuses it.

## 5. config.yml

```yaml
platform:
  baseDomain: dkphall.com
  superAdmins: ["YOUR_DISCORD_USER_ID"]
```

Leave `web.url: https://truenorth.page` as it is. It keeps truenorth.page
registered as True North's domain and is still used for the Google Drive
callback.

Then deploy and restart:

```sh
git pull
docker compose up -d --build --force-recreate
```

`--force-recreate` matters: config.yml is mounted as a single file, and many
editors save by writing a new file, which a running container never sees.
Check what the container sees with
`docker compose exec web grep -A3 "^platform" /config/config.yml`. If
dkphall.com still shows the guild's login page, or Discord sends you back to
truenorth.page, the container is still on the old config.

## 6. Check it

- https://dkphall.com shows the DKPHall landing page.
- https://truenorth.page and https://truenorth.dkphall.com show True North.
- https://nope.dkphall.com says there is no guild there.
- Log in on truenorth.page: you go to dkphall.com, Discord asks you to
  authorize, and you land back on truenorth.page logged in.
- https://dkphall.com/account lists True North (Lifetime) and, for super
  admins, every guild.

Everyone has to log in once more after the switch, because sessions are now
made through dkphall.com.

## If Chrome shows a red "Dangerous site" warning

Google Safe Browsing can flag a brand-new domain that shows a "Log in with
Discord" button, because Discord phishing pages look like that. Check
https://transparencyreport.google.com/safe-browsing/search?url=dkphall.com.
To clear it: add dkphall.com to Google Search Console (verify with the DNS TXT
record in Cloudflare), open Security & Manual Actions > Security issues, and
request a review explaining what the site is. Reviews usually take a few days.

## Rolling back

Remove `platform.baseDomain` from config.yml and restart. Every address goes
back to serving True North with its own login.
