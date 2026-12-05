# Move your Apple Music library to TuneTrek (iPhone Shortcut)

The Shortcut reads your Apple Music songs on the iPhone and sends a plain list of them
(title, artist, album, length) to TuneTrek. TuneTrek then looks up each song in its own
catalogue and adds the matches to your account:

| What you send from Apple Music | Where it lands in TuneTrek                      |
| ------------------------------ | ----------------------------------------------- |
| Favourite Songs                | **Liked songs**                                 |
| Whole library                  | a playlist called **Apple Music library**       |
| A playlist                     | a playlist with the **same name**               |

Nothing else is sent: no Apple ID, no password, no audio. Songs that aren't in the TuneTrek
catalogue are listed in Settings so you can see what's missing.

> **Before you start**
> - The import must be live on the API (the `feat/apple-music-import` changes merged). Until then
>   the Shortcut gets "404 Not Found".
> - iPhone with iOS 17.1 or later (needed for the **Favourite Songs** playlist). Library and
>   playlists work on older iOS.
> - Settings → Apps → Music → **Sync Library** on, so your library songs are on the phone.
> - Action names below are from iOS 17/18 in English. They can differ slightly between iOS
>   versions; I couldn't test on a real iPhone, so if a name doesn't match, search for the
>   closest one in the action list.

---

## Step 1 — Get your import code (in TuneTrek)

1. Open TuneTrek, sign in, go to **Settings**.
2. Find **Import from Apple Music** → **Import code** → tap **Make a code**.
3. Tap **Copy**. The code is shown only once. If you lose it, tap **Make a new code**; the old
   one stops working at once.

Keep the code private: anyone who has it can add lists to your imports (they can't read
anything). Tap **Turn off** when you're done migrating.

---

## Step 2 — Build the Shortcut (once)

Open the **Shortcuts** app → **+** (top right). Name it **Apple Music → TuneTrek**
(tap the name at the top → Rename).

Add the actions below in order. To add an action, tap **Search Actions** at the bottom and type
its name. "Variable" means: long-press or tap the field, then pick the variable from the bar
above the keyboard.

### A. Settings at the top

1. **Text** → paste your import code. Tap the action's output ("Text") → **Rename** → `Import code`.
2. **Text** → `https://tunetrek-api-paattubookus-projects.vercel.app/v1/import/apple-music`
   → rename the output to `Upload URL`.

### B. Choose what to send

3. **Choose from Menu** → prompt `What should I send to TuneTrek?`. Make three options:
   `Favourite Songs`, `Whole library`, `One playlist`.

   The action creates a slot under each option. Put these actions **inside** each slot:

   **Under "Favourite Songs":**
   1. **Get Playlist** → tap *Playlist* → choose **Favourite Songs**.
      (Shown as "Get songs in Favourite Songs" on some iOS versions.)
   2. **Set Variable** → name `Songs` → input: *Playlist* output of the previous action.
   3. **Text** `favourites` → **Set Variable** `Kind`.
   4. **Text** `Favourite Songs` → **Set Variable** `List name`.

   **Under "Whole library":**
   1. **Find Music** (shown as "Find All Music") → leave *Filter* empty, *Sort by* `Title`,
      *Limit* **off**.
   2. **Set Variable** `Songs` → the music found.
   3. **Text** `library` → **Set Variable** `Kind`.
   4. **Text** `Apple Music library` → **Set Variable** `List name`.

   **Under "One playlist":**
   1. **Ask for Input** → type **Text**, prompt `Playlist name (exactly as in Apple Music)`.
   2. **Get Playlist** → long-press *Playlist* → choose the **Provided Input** variable.
      *If it won't accept a variable on your iOS:* set *Playlist* to **Ask Each Time** instead
      and pick the playlist from the list when it runs (then type the same name in step 1).
   3. **Set Variable** `Songs` → the playlist's songs.
   4. **Text** `playlist` → **Set Variable** `Kind`.
   5. **Set Variable** `List name` → **Provided Input**.

### C. Turn the songs into lines (after **End Menu**)

4. **Repeat with Each** → input: variable `Songs`.
5. Inside the repeat: **Text**, and type exactly this, inserting variables where shown:

   ```
   [Repeat Item → Title] ||| [Repeat Item → Artist] ||| [Repeat Item → Album] ||| [Repeat Item → Duration]
   ```

   To insert `Repeat Item → Title`: tap where it goes, pick **Repeat Item** from the variable
   bar, tap the inserted blue bubble, and choose **Title** (if you're asked for a type first,
   choose **Music**). Do the same for Artist, Album and Duration. The separator is a space,
   three vertical bars `|||`, and a space.
6. **End Repeat** is added automatically.
7. **Combine Text** → input: **Repeat Results** → *Combine with* **New Lines**.

### D. Send it

8. **Get Contents of URL** → URL: variable `Upload URL`. Tap **Show More**:
   - *Method*: **POST**
   - *Request Body*: **JSON**
   - Add four fields, all type **Text**:

     | Key    | Value                                   |
     | ------ | --------------------------------------- |
     | `code` | variable `Import code`                  |
     | `kind` | variable `Kind`                         |
     | `name` | variable `List name`                    |
     | `songs`| variable `Combined Text` (from step 7)  |

   No headers are needed.
9. **Get Dictionary Value** → *Get* **Value** for key `songs` in *Contents of URL*.
10. **Show Notification** → `Sent [Dictionary Value] songs to TuneTrek. Open TuneTrek → Settings → Import.`

Tap **Done**.

---

## Step 3 — Run it

1. Run **Apple Music → TuneTrek**, choose **Favourite Songs**. The first time, iOS asks to
   allow access to **Apple Music** and to **connect to tunetrek-api-paattubookus-projects.vercel.app** →
   **Always Allow** both.
2. Run it again for **Whole library**. A big library takes a while in the Repeat step (roughly a
   minute per 1,000–2,000 songs); keep Shortcuts open until the notification shows.
3. Run it once per playlist with **One playlist**. Running the same playlist again adds only the
   songs that aren't in it yet.

Limits: up to 10,000 songs per run, 40 runs a minute.

---

## Step 4 — Finish in TuneTrek

1. Open TuneTrek → **Settings** → **Import from Apple Music**. Each upload appears under
   **Uploaded lists** within ~15 seconds.
2. Tap **Import**. TuneTrek matches about 12 songs at a time and shows progress per list.
   **Keep the page open** until it says *Import finished*. You can **Pause** and **Resume**
   later; it continues where it stopped.
3. Tap **Show songs not found** on a list to see what wasn't in the catalogue.
4. When you're done, tap **Turn off** under *Import code*.

---

## If something goes wrong

| What you see                                       | Fix                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| *Import code not recognised…* (401)                | The code was replaced or turned off. Make a new one in Settings and paste it into action 1. |
| 400 / *Bad Request*                                | A JSON field is missing or misspelled (`code`, `kind`, `name`, `songs`), or *kind* isn't `library`, `favourites` or `playlist`. |
| 404 *Not Found*                                    | The import isn't deployed to the API yet.                                                   |
| 429 *Too many attempts*                            | Wait a minute and run it again.                                                             |
| *Sent 0 songs*                                     | `Songs` was empty: check Sync Library is on, or the playlist name matches exactly.          |
| Songs not found that you know exist                | The title/artist in Apple Music differs a lot from the catalogue's. Search and like them by hand. |
| Shortcut stops partway on a huge library           | Run **Whole library** again later; duplicates aren't added twice.                           |

### What the upload looks like

One song per line:

```
Kesariya ||| Arijit Singh ||| Brahmastra ||| 268
Rasathi Unna ||| Ilaiyaraaja, P. Jayachandran ||| Vaidehi Kaathirundhaal ||| 4:24
```

Sent as JSON to `POST /v1/import/apple-music`:

```json
{ "code": "…", "kind": "playlist", "name": "Road trip", "songs": "line\nline\n…" }
```

Reply: `{ "jobId": "…", "songs": 48, "name": "Road trip" }`.
