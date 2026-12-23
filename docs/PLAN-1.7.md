# SillyChat 1.7: the master plan

Goal: more people talking to their real friends here every day. Not more menus, not more currency.

## What our own numbers said (23 Dec 2026, live database)
- 37 accounts; 31 joined in the first two weeks, 6 since.
- 15 of the 33 accounts older than a week sent a message after day 7.
- 6 people sent about 86% of the last 14 days' messages; about 91% of messages were in DMs and private groups.
- 2 of 37 had notifications on. 2 people had joined through a referral. Hardly anyone used voice notes or send effects.

Small numbers, so treat them as hints. They still point one way: private groups are the product, new groups stopped arriving, and almost nobody can be reached once the tab is closed.

## What the research said
| Finding | What we do with it |
|---|---|
| A chat app grows one complete friend group at a time ([atomic network](https://www.lennysnewsletter.com/p/the-atomic-network)) | One link that moves a whole group |
| Permission prompts are allowed about 30% of the time after an interaction, 12% without ([web.dev](https://web.dev/articles/permissions-best-practices)) | Ask after your first message, and only open the browser prompt from a tap |
| iPhone needs the Home Screen app for push ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados)) | Desktop first; iPhone gets the steps |
| Show common actions first, at most two levels ([NN/g](https://www.nngroup.com/articles/progressive-disclosure/)) | Short menus with one "More" |
| Responses under 200 ms feel good ([INP](https://web.dev/articles/inp)) | Theme art is static and painted once |
| Big apps are adding polls, backgrounds and event reminders to groups ([iOS 26](https://www.macrumors.com/2025/06/09/apple-announces-ios-26-messages-app-features/), [WhatsApp](https://about.fb.com/news/2026/01/whatsapp-group-chats-member-tags-text-stickers-event-reminders/)) | Plans with a vote and a reminder |
| Rewards can lower interest in things people already enjoy ([meta-analysis](https://pubmed.ncbi.nlm.nih.gov/10589297/)) | No new currency in this release |

## In 1.7
1. **Calmer everything**: sidebar, chat bar, message menu, chat details and admin.
2. **3D icon.**
3. **Notifications**: a line above the message box after you send something. "Not now" waits 3, 7, then 30 days, then stops. After turning it on, desktop browsers that support it offer to install the app.
4. **Bring your friend group**: name it, send one message, watch people arrive, or let them scan a code.
5. **Themes with their own world**: motif, horizon and bubble shape for every theme.
6. **Groups and DMs**: plans (who is going, with a reminder), mark as unread, redrawn bubble tails, cleaner polls.
7. **Release**: 1.7 is the app. Classic 1.4 is a small line at the bottom of Appearance.

## Left out on purpose
- **Disappearing messages**: they remove the evidence when someone is bullied.
- **Streaks**: they keep people opening an app out of worry ([EDRi summary](https://edri.org/our-work/new-study-reveals-how-young-people-are-influenced-by-gamification-features-on-snapchat/)).
- **Video calls**: hardly anyone has used voice yet, and the free tier is small.
- **Government (2.0)**: needs more active people first.

## How we will know it worked (check two weeks after release)
- People with notifications on: from 2 to 10.
- New groups with 3 or more active people in a week: at least 3.
- Share of messages from the top 6 people: below 70%.

If groups are created but stay empty, the problem is the invite message or a blocked site, not missing features.
