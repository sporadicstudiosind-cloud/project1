# Pending: has_poll (needs the owner to approve applying migration 0043 to the live database)

Saves ~280K D1 rows/day: message pages without a poll skip the 3 poll lookups.

Order: 1) `npx wrangler d1 migrations apply sillychat --remote` after moving 0043_has_poll.sql into worker/migrations/; 2) apply the patch below; 3) gate the poll lookup in serializeMessages on `rows.every(m => m.has_poll !== undefined)` and only query ids with has_poll = 1; 4) deploy.

```diff
diff --git a/worker/src/routes/features.ts b/worker/src/routes/features.ts
index 0c8af19..b6317f8 100644
--- a/worker/src/routes/features.ts
+++ b/worker/src/routes/features.ts
@@ -152,8 +152,8 @@ r.post('/api/conversations/:id/polls', requireAuth, async (c) => {
 
   const t = now();
   const inserted = await first<{ id: number }>(env.DB,
-    `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind)
-     VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, 'user') RETURNING id`, convId, me, question, t);
+    `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind, has_poll)
+     VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, 'user', 1) RETURNING id`, convId, me, question, t);
   const mid = Number(inserted!.id);
   await batch(env.DB, [
     stmt(env.DB, 'INSERT INTO polls (message_id, question, multiple, anonymous, quiz_correct, quiz_explanation) VALUES (?, ?, ?, ?, ?, ?)', mid, question, multiple ? 1 : 0, anonymous ? 1 : 0, quiz ? quiz.correctOptionIndex : null, quiz?.explanation || null),
@@ -278,9 +278,9 @@ r.post('/api/messages/:messageId/forward', requireAuth, async (c) => {
   // Batch 1: insert the copies and read back their ids (D1 batches cannot reference each other's ids).
   const t = now();
   const inserted = await batch(env.DB, targets.map((conv) => stmt(env.DB,
-    `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind)
-     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'user') RETURNING id`,
-    conv.id, me, src.body, src.attachment_url, src.attachment_name, src.attachment_type, t, forwardedFrom)));
+    `INSERT INTO messages (conversation_id, user_id, body, reply_to_id, attachment_url, attachment_name, attachment_type, created_at, forwarded_from_id, kind, has_poll)
+     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'user', ?) RETURNING id`,
+    conv.id, me, src.body, src.attachment_url, src.attachment_name, src.attachment_type, t, forwardedFrom, srcPoll ? 1 : 0)));
   const newIds = inserted.map((res) => Number((res.results as any[])[0].id));
 
   // Batch 2: polls, options, conversation touch, read marker, un-archive for everyone else.
```
