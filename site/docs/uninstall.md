---
title: Uninstalling
description: Send your mail somewhere else first, then remove the Worker and its storage.
---
> Deleting the database and the bucket deletes your mail. The bucket holds the original `.eml` file of every message you received, so download anything you want to keep first.

1. **Send your mail somewhere else.** In the Cloudflare dashboard, open your domain's Email Routing rules. Point your address's rule at another email address, or delete the rule.
2. **Delete the Worker.**

    ```bash
    npx cf workers delete <name>
    ```

3. **Delete the database.** Its ID is `databaseId` in `mailbox.local.json`. The names of the Worker and the bucket are there too.

    ```bash
    npx cf d1 delete <id>
    ```

4. **Empty the bucket, then delete it.** Cloudflare only deletes empty buckets. Open the bucket in the dashboard and choose **Empty** in its settings. Then run:

    ```bash
    npx cf r2 buckets delete <name>
    ```

5. **Delete the Access application** in Zero Trust, under **Access controls → Applications**.

If you turned on [deploying on merge](/docs/deploy-on-merge/), turn it off before you start, or the next push creates the Worker again. Delete its API token too.

Email Sending and Email Routing stay on for your domain. Turn them off in the dashboard if nothing else uses them, and check your DMARC record if setup added one.
