**⚠️ Service Disruption — Dashboard & Bot Temporarily Unresponsive**

Hey everyone,

I want to give you a transparent rundown of a short outage that just happened, what caused it, and what I did to fix it.

**What happened**

Starting at approximately **18:08 UTC**, the bot's backend process stopped responding. The Discord bot itself may have appeared offline or unresponsive to commands, and the web dashboard stopped loading entirely — every page and API request just hung and eventually timed out instead of returning a response.

**How long it lasted**

The process was unresponsive for roughly **8 minutes**, from about **18:08 UTC to 18:16 UTC**, when I manually restarted the service and confirmed everything was back to normal.

**What caused it**

The underlying process froze (an internal hang, not a crash) — it stayed running but stopped processing any incoming requests or events, which is why it didn't restart on its own automatically. The freeze occurred shortly after the dashboard's AI assistant hit a rate limit from our AI provider during a multi-step request. I want to be upfront that I have not yet been able to 100% conclusively pin the freeze on that specific event — it's the most likely trigger based on the timing, but I'm continuing to monitor closely in case something else is at play.

**What I did**

1. Confirmed it was not a Discord-wide or Railway-wide outage — both platforms were reporting fully operational status the entire time.
2. Diagnosed that our own process had hung, based on the complete absence of log activity combined with every dashboard request timing out at exactly 300 seconds.
3. Manually restarted the service.
4. Verified immediately afterward that the bot reconnected to Discord successfully and that the dashboard was answering requests normally again (response times back down to a few milliseconds).

**Where things stand now**

Everything is currently fully operational — bot online, dashboard responsive. I'm keeping an eye on things to make sure this doesn't recur, and if it turns out to be linked to the AI assistant's rate-limit handling, I'll be tightening that up further.

Sorry for the disruption, and thanks for your patience while this got sorted out.
