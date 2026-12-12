# RosettaStonks Enhanced

<img src="./static/rosettastonks-48.png" alt="RosettaStonks extension icon" width="48" height="48">

A browser extension for **Rosetta Stone Foundations**. Open the extension popup to see how much time Rosetta Stone has recorded for each activity, compare it with the suggested duration, and inspect tracking diagnostics.

**Foundations only.** Fluency Builder and other Rosetta Stone products are not supported.

[Downloads](https://github.com/DarkOnGithub/RosettaStonks-enhanced/releases/latest) · [Install](#install) · [Read your activity time](#read-your-activity-time) · [Build from source](#build-from-source)

## Install

Open the [latest release for this repository](https://github.com/DarkOnGithub/RosettaStonks-enhanced/releases/latest) and download the file for your browser from **Assets**. The files named **Source code** are not installable packages.

| Browser | Download | Installation |
| --- | --- | --- |
| Chrome or another Chromium-based desktop browser | `rosettastonks-chrome.tar.gz` | Extract the archive and load the folder as an unpacked extension. |
| Firefox 140 or newer | `rosettastonks.xpi` | Load the unsigned XPI as a temporary add-on. |

### Chrome and Chromium

1. Extract `rosettastonks-chrome.tar.gz` to a folder you can keep. Find the folder that contains `manifest.json`.
2. Open `chrome://extensions` in Chrome, or the equivalent extensions page in your browser. Turn on **Developer mode**.
3. Choose **Load unpacked** and select the folder containing `manifest.json`. Keep the folder in place while the extension is installed.

### Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on**, then select `rosettastonks.xpi`.

The current release workflow does not sign the XPI. Firefox removes a [temporary add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) when the browser restarts.

## Read your activity time

1. Sign in to Rosetta Stone and open a **Foundations lesson overview** in the active tab.
2. Open the RosettaStonks popup. Leave **Activity mode** on **Normal** if you only want to check progress.
3. If the lesson does not appear, use the circular **Refresh activities** button. Look for the time marked **logged** on each activity card.

| What you see | What it means |
| --- | --- |
| **Suggested duration** | Rosetta Stone's estimate for that activity. |
| **Logged time** | The time Rosetta Stone has saved for that activity. |
| **Target** | A cumulative total. A 30-minute target with 8 minutes logged leaves 22 minutes. |
| **Not started** | No matching activity record was found. |
| **Time unknown** | The extension could not reliably read the saved time. It does not mean zero minutes. |

The lesson, unit, and course counters may cap each activity at its suggested duration, so they can differ from a sum of the individual logged times. The recorded time is not proof of study time, and Catalyst credit is reported separately.

### Activity modes

| Mode | What it does |
| --- | --- |
| **Normal** | Opens activities as usual without altering the time recorded for them. Use this mode to check progress or study manually. |
| **Top-up** | Can add time to a learning record without the equivalent study time. It does not answer or advance exercises. |
| **Auto** | Can advance and complete exercises automatically and supports an activity queue. It can affect the account's activity records. |

<img src="./docs/rosettastonks-popup-mock.png" width="440" alt="RosettaStonks popup mockup with Normal, Top-up, and Auto modes and sample activity times.">

*Popup mockup with sample data.*

The modes are mutually exclusive. **Manual validation** is a separate control that can submit exercise scores and completion without adding time. Viewing progress in **Normal** does not need it.

Keep **Top-up**, **Auto**, and manual validation unused unless you are explicitly authorized to modify the learning records. Recorded time and completion are not proof of study or Catalyst credit.

## Troubleshooting

- **No lesson detected:** Make sure the active tab is a Foundations lesson overview, then refresh both the page and the popup's activity list.
- **Chrome cannot load the extension:** Select the extracted folder containing `manifest.json`, not the archive or its parent folder.
- **The Firefox extension disappeared:** Temporary installation ends when Firefox restarts. Load the XPI again from **This Firefox**.
- **The saved time looks wrong:** Open **Advanced → Diagnostics**. **Saved activity time** and **Recent requests** can help distinguish recorded data from a read failure. JSON includes diagnostic context; CSV contains request rows. Review exports for account information before sharing them.

## Build from source

You need **Deno 2.x** and **GNU Make**. Firefox packaging also needs `zip`. If you use Nix, `nix develop` opens the project's development shell.

```sh
make chrome    # Unpacked extension in the repository root
make mozilla   # Unsigned rosettastonks.xpi
```

The build uses a different manifest for each browser. If you built both and want to load the repository folder in Chrome, run `make chrome` last. See the [Makefile](Makefile) and [Deno tasks](deno.json) for build details.

## Credits and license

Based on [RosettaStonks by m1dugh](https://github.com/m1dugh/RosettaStonks). This repository is distributed under the [MIT License](LICENSE).
