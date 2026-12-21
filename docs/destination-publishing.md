# Destination publishing

Apply the migration manifest or use the generated installer for a new database. Configure the server's Supabase URL, anonymous key, service role key and wallet authentication as usual. Set comma-separated wallet addresses in the server environment and restart the application.

- `DESTINATION_EDITOR_WALLETS` grants draft access and editing.
- `DESTINATION_PUBLISHER_WALLETS` also grants publishing and archiving.
- Empty lists grant no access. A support secret or demo session cannot act as a named editor.

Sign in with a listed wallet and open `/manage/destinations`. Choose an existing slug or create one. The slug is permanent after the first save. Use a site-local image path from the deployed public assets, such as `/coast.jpg`, and write a description of what the image shows. The path check validates the format. Check the image itself in Preview.

Save incomplete drafts as often as needed. The editor compares the working copy, the last saved draft and the public version. Follow the validation links to correct missing fields. A package needs a positive whole number of days and one nonempty plan per day. Save the final changes before publishing.

Publishing updates `/destinations` and `/destinations/<slug>`. Archiving hides the listing and detail page while retaining the draft and history. Later saves leave the destination hidden until a publisher releases it again.

If a second editor saves first, compare both copies. Keeping your text only updates the revision you are editing against. Review or merge the content in the form before explicitly saving again. The competing revision remains in history.

The server stores the verified wallet, action and time with each immutable revision. Publication and archive actions also go to the privileged audit log. The public view exposes only the slug, release number and published content. The editor manages descriptive content and day plans independently of booking inventory.
