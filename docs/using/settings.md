---
covers:
  - apps/web/src/features/settings
  - crates/wf-core/src/settings
  - apps/web/src/lib/theme
  - apps/web/src/app/styles/states.css
  - apps/web/src/app/styles/buttons.css
  - apps/web/src/app/styles/base.css
checked: 2027-01-02
---
# Settings

Settings hold your appearance, your theme file, your integration keys, your
access tokens and the acceptance of the privacy disclaimer.
Most of them are saved to your account, so they follow you to every device you
sign in on. The one exception is integration keys in the desktop app, which stay
on the computer you are using.

## How to

1. Pick a light theme and a dark theme, and set **Button size**. Changes apply at once.
2. To use your own theme, click **Template** under **Theme file** to download the
   starter file, edit it, and upload it again — or import a VS Code `.json` / JSONC
   color theme file directly (up to 512 KB). A file with a problem is refused, and
   the list of problems tells you what to fix. The app never applies half a theme.
3. Enter an integration key (for example Zotero or Semantic Scholar). In the web app,
   keys are stored with your settings and read back the same way for every feature
   that needs them. In the desktop app they are kept on this computer, and signing in
   does not move them to your account.
4. When the privacy disclaimer changes, you are asked to accept it again before
   the app opens.

On a phone, Settings opens with your account card (your initials, name and
email) above a persistent **Find a setting** search bar and the list of groups.
Tap the card to open Account, tap a group to open it, or type in **Find a setting**
to jump straight to a control. Tap **All settings** at the top to go back to the list.

## Button size

**Button size** under **Appearance** sets how tall buttons are everywhere:

| Button size | Small buttons | Other buttons |
| --- | --- | --- |
| **Compact** | 24 px | 32 px |
| **Default** | 28 px | 36 px |
| **Comfortable** | 36 px | 44 px |

On a phone or tablet every button and toolbar tool is at least 44 px tall,
whatever you pick, so a finger can hit it. The desktop app keeps the sizes
above, even on a laptop with a pen or touch screen. The x on a tag and the colour
swatches stay small and are spaced apart instead. Themes change how buttons
look, never how big they are.

## What is on each tab

The tabs appear in this order.

- **Account**: a card with your initials, name and email, and **Sign out**
  (not shown for a local-only account). Below it, the **This account** card lists
  your Account ID, role and org, and a way to change your password.
- **Organization**: a group of its own in the list. A card with your lab's name and member count, the **Members** card, and the invite codes. **New account**, **Create or join another lab** and **Leave** are in **More actions** (⋯) at the top right.
- **Appearance**: your light and dark themes, **Surfaces** (**Borderless**,
  **Liquid Glass**, or **Bordered**), **Card tint**, **Button size**,
  **Animation speed**, **Reactive animations**, **Tilted cards**, **Scanlines**,
  and the **Theme file** (WeaveForge JSON or VS Code `.json`/JSONC import).
- **Search**: how much each field counts in search results. **Push these down the
  results** lets you pick the items that should rank lower.
- **Paste**: the switches for cleaning up text when you paste it. See [Paste](paste.md).
- **Editor**: preferences for how the editor behaves while you write.
- **Workspace**: the folder your workspace uses on this computer, and **Bring changes
  back in** for edits the app held back, so you choose which version to keep.
- **Modules**: a switch for each part of the app, such as Papers or Plan. A module
  you switch off leaves the menus, the Home cards and the command list; its files
  stay in your workspace. Home, Workspace and Settings are always on. Switching off
  a module that others need asks first and names them; click **Turn off** to go
  ahead. The switches are saved in the workspace, so every computer using it shows
  the same modules.
  Above the switches, **Reader**, **Thesis** and **Lab** set them all in one click:
  Reader keeps Papers, Notes, Reading lists, Wiki and Graph; Thesis turns off
  Experiments, Logbook and the lab tree; Lab turns everything on. Under **Combined
  views**, give a view a name, tick two or more modules and choose **Add view**: the
  sidebar then shows one entry with the modules as tabs. **Add Library (Papers +
  Notes)** makes the common one in one click; **Remove** takes a view away.
- **Mods**: add-ons from other people, off until you tick **Allow community
  mods**. See [Mods](mods.md).
- **AI**: **AI provider**, where you choose the model and enter its **API key**, and
  **AI assistant access**, which lets an AI assistant read the sources you pick and
  propose changes. Every proposed change waits for your review. In the desktop app,
  this tab also has a section for AI tools on this computer.
- **Access tokens**: the tokens that let scripts and AI tools reach your workspace.
  See the two sections below.
- **Integrations**: the metadata sources for your library. Click one to enter its keys.
- **Connections**: the open project's git and chat services that
  version its work and post plan updates. Click one to set it up; its token is
  kept with that project only.
- **Calendar**: desktop-only deadlines card on Windows wallpaper, plus a note that
  old calendar links stopped working. See the calendar section below.
- **Pen** (desktop): stylus, palm rejection, and ink hardware preferences.
- **Local MCP** (desktop): local Model Context Protocol server settings and client setup
  for connecting coding agents on this computer.
- **Data**: **Your data** to export, the **Application log**, **Space on this
  computer**, and **Delete account** at the bottom if you have an account.
  It asks for a one-time code from your email, then removes your files on the
  server, your access tokens, share links, shared documents and grants, your
  profile and your sign-in. Your workspace folder stays on your computer.
- **Updates**: the version you are running and any update for the desktop app.

## Themes

The **Appearance** tab offers these themes. You pick one light and one dark theme,
and the app follows your computer's light or dark setting.

<!-- generated:themes -->

<!-- Generated by scripts/update-docs.mjs — run `npm run docs:generate`. -->

- Light (8): Poster, CRT, Paper, Latte, Honey, Vivid Light, Pastel Light, Confetti
- Dark (9): Poster dark, Amoled, Slate, Mocha, Dracula, High Contrast, Vivid Dark, Pastel Dark, Confetti Dark

<!-- /generated:themes -->

Amoled keeps the page and the side panel pure `#000000` black, with cards one grey step
up. Its colours come from the Radix Colors dark scales, so every card, chip and
button reads clearly.

Every theme moves controls the same way; only the feel changes. A button, or
a card you can open, rises a little when you point at it and sinks into its
shadow when you press it. A ghost button, such as **More actions** (⋯), stays
clear until you point at it, then rises the same way. Rows, tabs, tools and the
links in the side panel only tint. Text links underline. A card you cannot open
stays still. Poster uses hard, offset shadows, CRT moves in small steps, and
**Reactive animations** makes the same moves springier and tilts cards. In
Poster and CRT every control casts the same shadow depth, and cards a little
deeper. The shadow stays where it is while the button moves onto it, and
when your system asks for reduced motion, buttons no longer rise and a
press happens at once instead of sliding.

On a phone, dialogs and menus open as sheets from the bottom of the screen,
with a small handle at the top. A page with nothing in it yet shows a large
coloured tile, a big heading and a line on how to start.

## API tokens

An API token is a key for scripts. With one, a Python script or notebook can send
experiments, measurements and files into your WeaveForge workspace. It works without
using your sign-in, so you can revoke it on its own without signing out anywhere.

To make one:

1. Open **Settings** and go to the **Access tokens** tab.
2. Under **Python SDK access tokens**, click **Generate token**.
3. Type a **Name** you will recognise later, such as the computer or project it is for.
   The **Create token** button stays off until you have typed a name.
4. Pick an **Expiration**: **Never expires**, **7 days**, **30 days**, **90 days**
   or **1 year**. The choice starts on **90 days**.
5. Click **Create token**.

Copy it straight away. The new token appears in a window titled **Copy your new
token**, and that is the only time the full token is shown. Click **Copy token**
to copy it, and the button changes to **Copied** when it works. Store it somewhere
safe. If you lose it, you cannot see it again, so make a new one.

The panel shows the install and setup lines for the Python package above the list.
Put your token where those lines say.

Each token in the list shows its **Name**, a short prefix so you can tell tokens
apart, when it was created, when it **Expires**, and when it was **Last used**
(or **Never** if it has not been used yet).

To stop a token working, click **Revoke** on its row. WeaveForge asks **Revoke this
token?** and warns you that scripts using it will stop working immediately. Click
**Revoke** to confirm. If a script still needs access, make a new token and put it
in the script.

## Tokens for AI tools (MCP)

An AI tool such as Codex can read and write your WeaveForge workspace through the
MCP connection. It signs in with a token of its own, which you make here. For how to
connect each tool, see [Integrations](integrations.md).

To make one, go to the **Access tokens** tab and find **AI client (MCP) tokens**.
Click **Create MCP token**. If you already have one, the button says **Create
replacement** instead. That makes another token, and the existing ones keep working
until you revoke them.

You do not choose a name for these tokens. WeaveForge names them for you, and each
row shows its short prefix and when it was last used, or **Not used yet** if it has
not been used.

Copy the token when it appears. The panel shows it once, so click **Copy** before
you leave the page. A token for an AI tool does not expire.

To stop an AI tool from connecting, click **Revoke** on its row. WeaveForge asks
**Revoke this MCP token?** and says that any AI client using it stops working at once.

This section only appears where AI tool tokens are served. In the desktop app, AI
tools connect to this computer instead; see [Integrations](integrations.md).

## Calendar

Calendar links made in versions before 0.9.8 no longer work, and the app no
longer makes them. The calendar they were added to stops updating. You can
remove it from your calendar app.

In the desktop app on Windows, the **Calendar** tab has **Show deadlines on the
desktop**. It puts a small card with your next deadlines on your wallpaper. The
card reads the workspace folder on this computer, so it stays empty when no
folder is open.

## Reference

Theme files are capped at 64 KB for WeaveForge theme JSON and 512 KB for direct
VS Code `.json` / JSONC theme imports. A WeaveForge theme file can set up to 24 colours,
three fonts and three corner radii. Colours must be hex, rgb or hsl, or one of
four keywords. Font stacks name up to five families, and values with stylesheet
syntax are rejected. A file reports at most 50 problems.

Appearance settings are checked when they are read back. A value that is not
recognised is dropped and the default is used. The animation speed is one of
0.25, 0.5, 1, 2 or 4 times normal.

An integration key is read from the provider's own entry first, then from the
older single-column storage it used to live in.

The disclaimer must be accepted again whenever its version is raised. A
settings row with no acceptance time, or with an older version, asks for it. A
row with no version counts as version 1, so it is asked again too.

## Related

- [Storage and sync](sync.md) — where your settings are kept
- [Integrations](integrations.md) — the keys each integration needs
- [Theming](../building/themes.md) — how the theme file maps onto the app
