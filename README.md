# LASINDU MD REACT v2

WhatsApp channel post reaction website: full emoji keyboard, multi-emoji reactions, auto react with day count and a daily limit.

## Deploy (Railway, from Termux)
1. Replace the files in your repo with these files.
2. `git add . && git commit -m "v2" && git push`
3. Railway runs `npm start` on its own. No packages needed (zero dependencies).

## Environment variables (all optional)
| Name | Purpose |
|---|---|
| API_BASE | React API url (default: Sadew's replit API) |
| ADMIN_KEY | Password so only you can create or delete auto jobs |
| TG_BOT_TOKEN | Telegram bot token, which turns the bot on |
| MIN_GAP_MS | Gap between API calls, default 1200 |
| AUTH_DIR | WhatsApp session folder, default ./auth |
| TZ_NAME | Day reset time zone, default Asia/Colombo |

Auto jobs are saved in data.json and the WhatsApp session in ./auth. On Railway, add a Volume mounted at `/data` and set `DATA_FILE=/data/data.json` and `AUTH_DIR=/data/auth` so both survive redeploys.

## New-post auto react
Go to Auto, open WhatsApp link, enter your number and press Get pair code. Then in WhatsApp go to Linked devices, choose Link with phone number, and enter the code. The server detects new channel posts through this link and sends the reactions through the React API.

## Telegram commands
/react <link> <emojis> · /auto <link> <emojis> [days] [perDay] · /daily <link> <emojis> <perDay> [days] · /jobs · /stop [id] · /stats
