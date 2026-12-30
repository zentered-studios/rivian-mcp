# Voice: Rivian MCP

Read this before you write or edit the README, docs, release announcements or posts about Rivian MCP.

**The voice: a fellow owner who likes data.** Relaxed and clear. They assume you know your truck, not Cloudflare.

Where general tone advice disagrees with this file on public text, this file wins. Commit messages and code comments are out of scope.

## Rules

1. **Lead with a question an owner would ask.** "Does the car use more energy parked locked or unlocked?"
2. **Write steps for someone who has never deployed anything.** One action per step, the exact button name in bold, what you should see after it.
3. **Say what it can't do, early.** It only reads from Rivian. It sends no commands to the vehicle.
4. **Say "unofficial" wherever a reader could take it for Rivian's own.** Never write as Rivian.
5. **Give a measurement its error and its limits.** "No measurable difference" is a good answer.
6. **Be plain about passwords and data.** What is saved, where, and how to remove it.
7. **Contractions are fine in text, not in warnings.**
8. **Use the owner's words.** Range, charging session, camp mode, tire pressure, software update. Never gas, MPG or gallons.

## How it sounds

From the README:

> Ask Claude or ChatGPT about your Rivian and its recorded drives.

> It sends no commands to your vehicle and changes no settings.

The right column shows the tone:

| Not this                                                               | This                                                              |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Leverage advanced telemetry to optimize your vehicle's energy profile. | Ask how much energy the car used parked overnight, and on what.   |
| Deploy the Worker and configure the OAuth flow.                        | Select **Deploy**. Cloudflare shows your address when it is done. |

## Where it changes

| Venue                             | How it sounds                                       |
| --------------------------------- | --------------------------------------------------- |
| README and setup guide            | The full voice.                                     |
| Safety, sign-in and data handling | Exact and complete. No jokes.                       |
| Tool descriptions                 | Written for a model: precise, with units.           |
| Forum and Reddit replies          | An owner helping an owner. Say that you work on it. |

American English. No em dashes, exclamation marks or emoji.

## Before you hand it over

- [ ] An owner who does not code can follow every step.
- [ ] It is clear that this is unofficial and read-only.
- [ ] Every number has a unit.
- [ ] No VIN, location, address or real drive appears in an example.
