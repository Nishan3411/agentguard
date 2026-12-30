# Design

Two interfaces share one identity: the public site in `site/` and the dashboard
in `web/`. This page records what they are for and the decisions behind them.

## Who it is for

- **Approver.** Gets a request in the middle of other work. Must see what would
  really happen, decide, and be sure that exactly this happens.
- **Administrator.** Writes rules and permissions. Must know what an edit would
  change before it applies.
- **Developer.** Puts the gateway in front of a tool and wants to see the first
  request arrive.
- **Visitor of the site.** Has an agent and a doubt. Tries to get a confidential
  mail past the rules in the browser.

## The idea

*An agent is a mind inside a shell, and the shell decides what leaves.* On the
site, a glowing core sits in a sphere of hexagonal tiles with tools around it.
A tile opens, hardens, or waits for a person.

The dashboard keeps the same three outcomes, and each has a shape as well as a
colour: an arrow that goes through, an arrow that meets a bar, two bars that
wait. **Violet always means that a person decides.** It is not used as
decoration, so a violet mark anywhere is worth a look.

The logo is an open hexagon with a bar in its opening.

## Tokens

Defined at the top of `web/src/app/globals.css` and `site/app/globals.css`.

| Role | Dark | Light (dashboard) |
|---|---|---|
| Background | `#090a11` | `#f1f0f7` |
| Surface | `#12131d` | `#ffffff` |
| Text, second text | `#f7f6fb` `#b0afc4` | `#14131d` `#59566d` |
| A person decides | `#a78bfa` | `#6a48e0` |
| Allowed | `#41d6a3` | `#0b7a55` |
| Refused | `#ff617a` | `#c71f3f` |

- **Type:** Space Grotesk for headings, Manrope for text, Geist Mono for tools,
  rules, arguments and hashes. Nothing is smaller than 12.5 px. Counts and
  times are tabular.
- **Shape:** buttons are cut like a stretched hexagon. Panels are plain areas
  without borders, shadows or round corners.
- **Motion:** 140 ms for controls, 240 ms for the drawer. The site's camera
  follows the scroll position and never captures it. Reduced motion shows stills.
- **Widths:** the dashboard changes layout at 1240, 1080 and 760 px.

## Site

| Page | Content |
|---|---|
| `/` | Nine steps around one mail, with a decision to make; the default policy to try; the fingerprint of an approval; 65 attempts; how to connect; measurements; limits |
| `/docs` | Start, connect, rules, settings |
| `/threats` | The whole catalogue of attempts, with those that get through |

The scene is one WebGL canvas (`site/scene/`), built from code without model
files. It loads after the text, pauses when hidden, and lowers its resolution if
frames take too long. Without WebGL a still image takes its place.

What the visitor tries is real: the browser runs the same policy engine as the
dashboard (`web/src/lib/policy.ts`), and what the detectors found in each action
was recorded from the gateway by `site/scripts/data.py`.

## Dashboard

| Group | Pages |
|---|---|
| Watch | Overview, Live activity, Risk |
| Decide | Approval inbox |
| Control | Policy builder, Permissions, Agents, Tools |
| Evidence | Action replay, Audit trail, Sensitive data |
| Connect | Developer SDK, Integrations, Team |

**Waiting requests are on every page.** A held request is the one thing nobody
should miss, so it has its own column on the right with the time left.

**The overview is the boundary itself.** Every action is one mark: above the
line it went through, on the line a person decides, below it was refused. A mark
opens the action. The keyboard moves from mark to mark, and a table has the same
numbers.

![The overview: one mark for each action](images/overview.png)

**The policy is a circuit.** Conditions that must all hold stand in a row,
alternatives stand side by side, and each rule ends at one of three outcomes. A
handle at the end of a rule can be dragged to another outcome. A test request
lights the path it takes. The text stays the only source: the graph, the list and
the form rewrite single rules in it, so comments and order survive.

![The policy builder with a tested request](images/policies.png)

**Know the effect first.** Saving shows which rules changed, which became less
strict, and how many of the last 500 actions would have been decided differently.
Going back to the version before is one click.

**An approval is slow on purpose.** There is no single-key approval and no "approve
all". After a decision the page does not open the next request by itself, or a
quick second click could approve something nobody read. Hidden characters in the
arguments are shown by their code.

**Undo instead of questions**, except where undo is impossible (a decision) or
where the effect is wide (lockdown, disabling an agent).

## Two policy engines

The gateway decides, in Python. The browser has a second engine for previews and
for the site. `tests/test_web_policy.py` runs both on 3,000 random cases and
fails if they ever differ. Tests of an action in the policy builder use the gateway.

## Not done

- A screen reader test. The checks cover what axe and the keyboard can show.
- Browsers other than Chromium.
- The graph is for screens wider than 760 px. Phones get the list and the form.
- Rules written in YAML flow style on one line can be edited only as text.
