# Judging System

This document explains how HackKU judging works: first as a high-level overview for organizers and contributors, then as a technical reference covering the routing algorithm, the ranking math, and the data model.

| Concern | Source of truth |
| :--- | :--- |
| Judge-facing actions (lock, visit, absent, submit) | [`app/actions/judging/judge.ts`](../app/actions/judging/judge.ts) |
| Admin actions | [`app/actions/judging/admin.ts`](../app/actions/judging/admin.ts) (empty) |
| Tables | [`db/schema.ts`](../db/schema.ts): `judgeInfo`, `challenge`, `project`, `projectVisit`, `judgePodium` |
| Lock lease length | `judgeLockDuration` in [`constants.ts`](../constants.ts) |
| Permissions | `judging` resource in [`lib/auth/permissions.ts`](../lib/auth/permissions.ts); see [auth.md](./auth.md) |


---

# Part 1: Overview

## The Core Idea: Smart Shortlisting, Human Finals

Judging hundreds of projects across two rooms with a limited number of judges means no judge can see everything, and judges disagree about what a "good" score is. The system splits the problem in two:

| Who | Job |
| :--- | :--- |
| **Software** (Phases 1 and 2) | Route judges to tables without collisions, collect *comparisons* (which erase harsh/generous grader bias), and narrow each room to a small **finalist shortlist**. |
| **Humans** (Phase 3) | A fresh panel visits only the finalists back-to-back and decides 1st, 2nd, and 3rd. |

The software never picks a winner on its own. Its goal is that **the true winners are very likely on the shortlist**. Monte Carlo simulations across rooms of 37, 50, and 100 projects confirm that a Top 4 to 5 shortlist captures the true top 3 roughly **91% to 95%+** of the time (and the true #1 **99% to 100%** of the time) when staffed at $N/J \le 2.8\text{--}3.6$, while the 0–3 challenge rubric with size-adaptive finals captures the global challenge winner **93% to 100%** of the time across all challenge sizes.

## Vocabulary

| Term | Meaning |
| :--- | :--- |
| **Track** | One of two judging rooms, `GENERAL` or `THEME`. Every project and every track judge belongs to exactly one. |
| **Hackathon Challenge** | A prize category (not sponsor-run) that teams from *either* room can enter. Scored with a rubric, see [Challenge Rubric](#challenge-rubric). |
| **Sponsor Challenge** | A sponsor-run prize. Sponsors visit projects but record scores in their own system. |
| **Visit** | One judge (or sponsor) at one project, from assignment until "Done". |
| **Table lock** | A rule that only one judge or sponsor may be at a table at a time. |
| **Podium** | A judge's personal Top 4 among the projects they visited. |
| **Finalist** | A project advanced to Phase 3. |

## Timeline

```mermaid
flowchart LR
    P1["Phase 1<br/>Main Expo<br/>100 min"] --> P2["Phase 2<br/>Top-4 Podium<br/>5 min"]
    P2 --> P3["Phase 3<br/>Finals<br/>30 min"]
    P3 --> P4["Phase 4<br/>Wrap-Up<br/>10 min"]
```

| Phase | Duration | Participants | What happens |
| :--- | :--- | :--- | :--- |
| **1. Main Expo** | 100 min | Track judges, sponsors | Judges are routed table to table (about 5 min pitch plus 1 min walk) and compare each project to the one before. Sponsors visit their challenge entrants through the table locking but with no scoring. |
| **2. Top-4 Podium** | 5 min | Track judges | Each judge drags their 4 favorite visited projects onto a podium. The system computes the shortlists. |
| **3. Finals** | 40 min | Track panels, challenge panels | A fresh 3-person panel per room visits that room's 4 to 5 finalists and picks 1st to 3rd. Separate challenge panels visit the finalists for each Hackathon Challenge (4 finalists, or 6 for challenges with 25+ total entries). |
| **4. Wrap-Up** | 10 min | Organizers | Confirm winners, resolve disqualification flags, finalize ceremony slides. |

## What Each Participant Sees

**Track judges**

1. Tap to receive a table. Only that table is locked to them.
2. After the pitch, starting from their second table, tap one of four buttons: **Much Worse**, **Slightly Worse**, **Slightly Better**, **Much Better** compared with the table they just left. A one-line private note is optional.
3. If the team entered a Hackathon Challenge, answer two quick factual toggles (see [Challenge Rubric](#challenge-rubric)).
4. Tap **Done**. The next table is assigned.
5. When the expo ends, drag a Top 4 onto the podium.

**Sponsors** see only the teams that entered their challenge and a single **Next Project** button. There is nothing to score.

**Organizers** get an admin dashboard that warns before the expo if a challenge has too many entrants for its sponsor representatives, resolves absent teams, and handles the Phase 4 checks.

## Fairness Guarantees

| Risk | How the design handles it |
| :--- | :--- |
| A harsh or generous judge skews scores | Judges give **relative** judgments between two tables, so a judge's personal baseline cancels out; a global order-drift term ($\beta_0$) removes recency bias, and per-judge reliability weights ($\gamma_j \in [0, 1]$) downweight noisy or inverted judges. |
| One room is judged more generously than the other | Rankings are computed **within each room only**. Cross-room comparison is done by humans in the finals. |
| Challenge scores tie at 5.0 | Challenges use a 4-level (0–3) **factual rubric** instead of a 1 to 5 star scale, adjusted for judge leniency via room-pooled BLUP. |
| Two judges stand at the same table | Table locks. |
| A team is never seen | A 3-view minimum floor (first priority), followed by a 35-minute post-minimum anti-starvation rule. |
| An absent team stalls the room | Two independent absent reports pause routing to that table. |
| A judge compared two great projects only indirectly | The Top-4 podium links non-adjacent tables. |
| A tech-less entry wins a tech challenge | Two judges flagging an entry triggers an organizer check. |

---

# Part 2: Technical Reference

## Phase 1: Routing

### Table Locks

A table is either free or held by exactly one judge under a time-limited **lease**.

```mermaid
stateDiagram-v2
    [*] --> Free
    Free --> Locked: acquire (judge assigned)
    Locked --> Free: Done tapped
    Locked --> Free: lease expires (10 min)
    Locked --> Free: absent report recorded
    Free --> Paused: 2nd distinct absent report
    Paused --> Free: organizer clears absent flag
```

The lease (`judgeLockDuration`, currently 10 minutes) is roughly twice the expected 5-minute pitch, so a judge who forgets to tap **Done** does not strand a table for the rest of the expo.

Acquiring a lock must be a **single atomic conditional write**, not read-then-write. In pseudo-SQL:

```sql
UPDATE project
SET    current_judge_id = :judge,
       judge_lock_expires_at = now() + :lease
WHERE  id = :project
  AND  NOT is_absent
  AND  (current_judge_id IS NULL OR judge_lock_expires_at <= now());
-- success  <=>  exactly one row updated
```

Otherwise two judges can both pass the "is it free?" check and both take the table. A judge holds at most one lock at a time.

### Visit Lifecycle

Each visit is a row that moves `BUSY` to `COMPLETED` (judged and released) or `ABSENT` (table empty). Only `COMPLETED` visits count as **views** and as comparison endpoints. Visits have a type: `TRACK` or `SPONSOR`.

A judge's **previous project** is their most recent `COMPLETED` visit. It must be derived on the server, never trusted from the client. An absent table does not break the chain; the next table is compared against the last table the judge actually judged.

### Choosing the Next Table

Let `E_j` be judge *j*'s **eligible set**: projects in the judge's track that are not absent, not currently locked, and not yet visited by *j*. For project *p* at time *t*:

* $v_p$ = number of completed visits.
* $w_p = t - \text{last visit time}$ (measured from expo start if never visited).

The router picks the next table by strict priority:

```mermaid
flowchart TD
    A["Judge taps Next"] --> B{"Any eligible project with<br/>fewer than 3 views?"}
    B -- yes --> B1["Tier 1: pick smallest v_p,<br/>ties by largest w_p then score"]
    B -- no --> C{"Any eligible project with<br/>v_p >= 3 and wait >= 35 min?"}
    C -- yes --> C1["Tier 0: pick largest w_p"]
    C -- no --> D["Tier 2: pick highest value score"]
    B1 --> E["Atomic lock acquire"]
    C1 --> E
    D --> E
    E -- "lost the race" --> A
    E -- won --> F["Visit created: BUSY"]
```

1. **Tier 1, minimum views (first priority):** every eligible project gets at least 3 views before anti-starvation or contender steering runs. Pick the smallest $v_p$, tie-breaking by largest $w_p$, then by Tier 2 value score.
2. **Tier 0, post-minimum anti-starvation (second priority):** once all eligible projects have $v_p \ge 3$, any eligible team that has waited 35 minutes or more since its last visit goes next, longest wait first. Putting anti-starvation *after* the 3-view floor at 35 minutes keeps max wait times bounded (~43 min) while letting Tier 2 handle ~75–83% of all post-minimum visits.
3. **Tier 2, information value:** once the floor and anti-starvation checks are clear, send judges where an extra comparison teaches the model the most.

If the best candidate is taken by another judge between selection and lock, the router falls through to the next candidate. If the eligible set is empty (everything locked), the judge sees a short wait state and the router retries. No new assignments are made after $t_{\text{end}} - 6$ minutes, so every visit finishes before the expo closes.

> [!TIP]
> Within each tier, break near-ties (within 5% of the tier's best score) uniformly at random. Without jitter, judges who finish together are all sent to the same "best" table, and everyone's visiting order becomes correlated.

#### The Tier 2 value score

Tier 2 treats the problem as **adaptive top-*K* identification** (Bayesian optimal experimental design / LUCB-style bandit logic): we do not need an accurate score for every project, only to know which ones belong in the top. Three factors multiply together using the latest 60-second model snapshot $(\hat\theta, \hat\beta_0, \Sigma, q)$:

$$
\text{value}(p \mid \text{prev}) \;=\; \underbrace{\bigl(\varepsilon + 4\,q_p(1-q_p) + \alpha_{\text{anchor}}\,q_p\bigr)}_{\text{boundary uncertainty + anchor calibration}} \;\times\; \underbrace{\left(\alpha_{\text{pos}} + (1 - \alpha_{\text{pos}})\,\frac{I_{\text{OL}}(\Delta;\tau_0)\,\sigma^2_\Delta}{1 + I_{\text{OL}}(\Delta;\tau_0)\,\sigma^2_\Delta}\right)}_{\text{relative variance reduction (Fisher info)}} \;\times\; \underbrace{\bigl(1 + \eta_{\text{new}}\,\mathbf{1}[\text{pair }(p,\text{prev})\text{ unseen}]\bigr)}_{\text{graph expansion bonus}}
$$

where $\Delta = \hat\theta_p - \hat\theta_{\text{prev}} + \hat\beta_0$, $\sigma^2_\Delta = \Sigma_{p,p} + \Sigma_{\text{prev},\text{prev}} - 2\Sigma_{p,\text{prev}}$, and $I_{\text{OL}}(\Delta;\tau_0) = \sum_{r \in \{-2,-1,+1,+2\}} P_r(\Delta;\tau_0)\,(-\partial_{xx}\ell_{\text{comp}}(\Delta,\tau_0;r))$ is the exact Ordered Logistic Fisher information at $\tau_0 = 1.2$. (If `prev` is null on a judge's first visit, replace the middle factor with $\sqrt{\Sigma_{p,p}}$.)

* **Boundary + anchor calibration ($\varepsilon = 0.01$, $\alpha_{\text{anchor}} = 0.40$):** $q_p$ is the model's current probability that $p$ is in the room's true top 3. The Bernoulli variance $4q_p(1-q_p)$ peaks at $1$ on the decision boundary ($q_p = 0.5$) and drops toward $0$ for clear cases. Adding $\alpha_{\text{anchor}} q_p$ keeps clear leaders ($q_p \to 1$) lightly active as calibration anchors so contenders get directly compared against the top projects and co-occur on Phase 2 podiums.
* **Information gain ($\alpha_{\text{pos}} = 0.15$):** Under a rank-1 Laplace update (Sherman-Morrison), $\frac{I_{\text{OL}}\sigma^2_\Delta}{1 + I_{\text{OL}}\sigma^2_\Delta}$ is the fractional reduction in contrast variance from comparing $p$ and $\text{prev}$. The floor $\alpha_{\text{pos}}$ balances head-to-head contender matching with pulling judges up from the lower half of the room.
* **Unseen-pair bonus ($\eta_{\text{new}} = 0.10$):** Mildly prefers uncompared pairs to strengthen comparison-graph connectivity. Optional: a small proximity bonus using `project.location` to shorten walks.

Because the model is refit periodically (about once a minute is plenty; $\hat\phi = 1$ may be used during Phase 1 snapshots before podiums exist), the router always reads a slightly stale but consistent snapshot.

#### Connectivity

A chain of comparisons only ranks two projects relative to each other if there is a path of comparisons between them. The comparison graph (projects as nodes, comparisons as edges) must be **connected within each room**. The 3-view floor makes this very likely, and the router can verify it with a union-find structure. If the graph is split into components, prefer candidates that bridge two components before using Tier 2.

### Absent Teams

* A judge who arrives at an empty table taps **Absent**. The visit becomes `ABSENT`, the lock is released, and the visit does **not** count as a view.
* The project is paused (`isAbsent = true`) only after **two distinct judges** report it. One report is weak evidence: a judge may simply be at the wrong table.
* Organizers can clear the flag if the team returns.

If a single judge is wrong about 10% of the time and errors are independent, the chance that at least 2 of 3 visiting judges are wrong is $3(0.1)^2(0.9)+(0.1)^3 = 0.028$, so requiring two reports cuts false pauses by roughly a factor of three.

### Capacity

With $J$ judges in a room, each completing about $n$ visits, and $N$ projects, the average views per project is

$$
\bar v = \frac{J\,n}{N}.
$$

The minimum-views floor is only achievable if $J\,n \ge 3N$. With about 13–14 visits per judge, a room needs at least $3N/13$ judges just to clear Tier 1 (for example, 12 judges for 50 projects). To leave enough post-minimum visits for Tier 2 adaptive routing to hit **~95% Top-3-in-Top-5 capture**, target a project-to-judge ratio of **$N/J \le 2.8\text{--}3.0$** (roughly 13–14 judges for 37 projects, 17–18 for 50 projects, or 35–38 for 100 projects; at $N/J \approx 3.6$, expect ~91% Top-3 and ~99% Top-1 capture). The admin dashboard should check capacity **before** the expo and warn if it falls below the floor.

### Sponsor Routing

Sponsors use the same lock and visit machinery with `type = SPONSOR`, with these differences:

* The eligible set is limited to projects whose `challengeIds` contain the sponsor's `sponsorAssignment`.
* There is no scoring UI, no comparison, and no minimum-views floor. The goal is that **each entrant is visited once** by a representative of that challenge.
* Capacity: one representative can see about 15 teams in 100 minutes, so a challenge with $N_c$ entrants needs $\lceil N_c / 15 \rceil$ representatives. When more than one is needed, the entrant list is split into disjoint partitions (for example by `location`) so representatives do not duplicate effort.

## What Judges Record

### Track Comparison

Starting from their second completed table, a judge compares the current project $a$ with the previous project $b$. The four buttons are stored as an integer on the visit's `rating` field:

| Button | `rating` | Meaning |
| :--- | :---: | :--- |
| Much Worse | `-2` | $a$ is much worse than $b$ |
| Slightly Worse | `-1` | $a$ is slightly worse than $b$ |
| Slightly Better | `+1` | $a$ is slightly better than $b$ |
| Much Better | `+2` | $a$ is much better than $b$ |

There is intentionally no "same" option. It forces a direction and keeps the likelihood simple. The first table has `rating = null`, because there is nothing to compare against, and serves as the chain's anchor.

### Challenge Rubric

For a Hackathon Challenge entry, the track judge taps two 4-level factual selectors (`0` to `3` each, sum `0` to `6`), stored per challenge in `challengeRatings`:

| Dimension | 0 | 1 | 2 | 3 |
| :--- | :--- | :--- | :--- | :--- |
| **Integration** | None / Superficial | Partial | Solid Use | Central Pillar |
| **Execution** | Mocked / Broken | Basic / Rough | Functional | Standout |

A 1 to 5 star scale is deliberately avoided. Teams from both rooms enter the same challenges, so star averages would reward whichever room had more generous judges and would produce many tied 5.0s. Using a 0–3 factual scale (upgraded from 0–2 after simulations showed +8 to +18 pp higher Top-1 capture on large challenges) reduces quantization ties while staying easy to answer consistently, and the room-pooled leniency adjustment below handles the rest.

## Phase 2: The Top-4 Podium

Adjacent-table comparisons have a blind spot: a judge who saw a great project at 1:00 PM and another at 2:15 PM never compared them. At the end of the expo, each judge drags their **4 favorite visited projects** into ranks 1 to 4.

* Judges reliably remember their top 3 or 4, not whether their 10th table beat their 11th. Limiting the task keeps it under 2 minutes.
* The podium links every pair in the top 4, and implicitly ranks those four above everything else the judge saw.
* A judge who visited fewer than 4 projects ranks all of them. A missing podium is allowed; it simply contributes no evidence.

## Ranking Model

Rankings are computed **separately for each room**. A judge only ever sees projects in their own track, so no comparison crosses rooms and no cross-room calibration is needed or attempted.

### Notation

| Symbol | Meaning |
| :--- | :--- |
| $\theta_p \in \mathbb{R}$ | Latent quality of project $p$ (higher is better). Only differences matter. |
| $\beta_0 \in \mathbb{R}$ | Global sequential order/recency drift intercept (positive if judges systematically favor newer tables). |
| $\gamma_j \in [0, 1]$ | Judge $j$'s signal weight / reliability. Capping at $1$ resolves scale non-identifiability and prevents any single judge from dominating; flooring at $0$ downweights noisy or button-inverted judges. |
| $\tau_j > 0$ | Symmetric "Much vs. Slightly" threshold for judge $j$ in logit units. |
| $x_k = \gamma_j(\theta_a - \theta_b + \beta_0)$ | Scaled latent advantage for comparison $k = (j, a, b, r)$. |
| $V_j$ | The set of projects judge $j$ completed (`COMPLETED` visits; retained even if judge $j$ drops out early). |
| $\pi_{j,1},\dots,\pi_{j,m_j}$ | Judge $j$'s podium, best first, where $m_j = \min(4, |V_j|)$. |

### Comparison Likelihood

Each comparison is modelled as a symmetric **ordered logistic** (cumulative-link) response on $x_k = \gamma_j(\theta_a - \theta_b + \beta_0)$. With $\sigma(u) = (1+e^{-u})^{-1}$ and overflow-safe softplus $\operatorname{sp}(u) = \max(u, 0) + \log(1 + e^{-|u|})$:

| Response ($r$) | Probability | Cancellation-Free Log-Likelihood $\ell_{\text{comp}}(x, \tau; r)$ |
| :--- | :--- | :--- |
| Much Better (`+2`) | $\sigma(x - \tau)$ | $-\operatorname{sp}(\tau - x)$ |
| Slightly Better (`+1`) | $\sigma(x) - \sigma(x - \tau)$ | $x + \log(1 - e^{-\tau}) - \operatorname{sp}(x) - \operatorname{sp}(x - \tau)$ |
| Slightly Worse (`-1`) | $\sigma(x + \tau) - \sigma(x)$ | $x + \tau + \log(1 - e^{-\tau}) - \operatorname{sp}(x + \tau) - \operatorname{sp}(x)$ |
| Much Worse (`-2`) | $1 - \sigma(x + \tau)$ | $-\operatorname{sp}(x + \tau)$ |

Use $\log(-\operatorname{expm1}(-\tau))$ for $\log(1 - e^{-\tau})$ to avoid catastrophic cancellation at small $\tau > 0$. As $\tau_j \to \infty$ the model collapses to a scaled Bradley-Terry win probability $\sigma(x)$.

### Why Judge Bias Cancels

A harsh judge shifts every absolute score they would give by some constant $b_j$. A comparison only sees the **difference** between two of that judge's own judgments, $(\theta_a + b_j) - (\theta_b + b_j) = \theta_a - \theta_b$, so $b_j$ drops out. Systematic recency bias across the room is absorbed by $\beta_0$, judge-to-judge usage of "Much" vs. "Slightly" is captured by $\tau_j$, and noisy or inverted judges are downweighted via $\gamma_j \to 0$.

### Podium Likelihood

Each podium is a partial ranking and enters as a weighted **Plackett-Luce** likelihood. With remaining risk set $R_{j,m} = V_j \setminus \{\pi_{j,1},\dots,\pi_{j,m-1}\}$:

$$
\ell_{\text{pod},j}(\theta, \gamma_j) \;=\; w \sum_{m=1}^{m_j} \left( \gamma_j \theta_{\pi_{j,m}} - \log \sum_{q \in R_{j,m}} e^{\gamma_j \theta_q} \right).
$$

The denominator contains every project the judge visited that is not already placed, so the podium also encodes "these four beat the rest". A judge who drops out before Phase 2 simply has $\ell_{\text{pod},j} = 0$ while all of their completed Phase 1 visits remain in the model.

### Fitting (Alternating Exact Newton)

Let $\mathcal{L}_j(\psi, \gamma_j, \tau_j) = \sum_{k \in C_j} \ell_{\text{comp}}(x_k, \tau_j; r_k) + \ell_{\text{pod},j}(\theta, \gamma_j)$ with $\psi = [\theta; \beta_0]$. Maximize the joint MAP objective:

$$
\mathcal{L}(\psi, \gamma, \tau) \;=\; \sum_{j=1}^{J} \mathcal{L}_j(\psi, \gamma_j, \tau_j) \;-\; \frac{\lambda}{2}\|\theta\|^2 \;-\; \frac{\lambda_\beta}{2}\beta_0^2 \;-\; \frac{1}{2\sigma_\gamma^2}\sum_{j=1}^{J}(1 - \gamma_j)^2 \;+\; \sum_{j=1}^{J}\bigl((a_\tau - 1)\log \tau_j - b_\tau \tau_j\bigr).
$$

* **Biconcavity:** $\mathcal{L}$ is **strictly concave** in $\psi = [\theta; \beta_0]$ for fixed $(\gamma, \tau)$, and **separably strictly concave** in each 2D judge pair $(\gamma_j, \tau_j) \in [0, 1] \times (0, \infty)$ for fixed $\psi$ (since $a_\tau > 1$ enforces $\tau_j > 0$).
* **Optimization:** Initialize $\theta = \mathbf{0}$, $\beta_0 = 0$, $\gamma_j = 1.0$, $\tau_j = \tau_0 = 1.2$. Alternate for up to 15 outer iterations (stop when $\max |\Delta\theta| < 10^{-7}$):
  1. **Step A ($\psi$):** Damped Newton's method with Armijo backtracking, solving $H \Delta\psi = g$ via dense Cholesky ($H = -\nabla^2_\psi \mathcal{L} \succeq \min(\lambda, \lambda_\beta) I \succ 0$).
  2. **Step B ($(\gamma_j, \tau_j)$ per judge):** Projected 2D Newton with KKT active-set clamping on $\gamma_j \in [0, 1]$ and interior-point damping on $\tau_j > 0$. During Phase 1 snapshots, hold $\gamma_j = 1.0$ for judges with fewer than 6 comparisons to avoid premature downweighting.

A room has tens of projects, so a full fit runs in milliseconds.

### Calibrated Uncertainty ($\hat\phi$ Variance Inflation)

Because a judge's Phase 1 comparisons and Phase 2 podium share persistent per-project taste offsets, the naive Laplace covariance $(-\nabla^2_\psi \mathcal{L})^{-1}$ understates uncertainty. Correct this with a **judge-clustered composite-likelihood variance inflation factor** $\hat\phi$:

1. At $\hat\psi$, compute per-judge scores $g_j = \nabla_\psi \mathcal{L}_j(\hat\psi)$ and negative Hessians $H_j = -\nabla^2_\psi \mathcal{L}_j(\hat\psi)$, with $H_{\text{data}} = \sum_j H_j$ and $H = H_{\text{data}} + \Lambda = L L^T$.
2. Form $M_j = L^{-1} H_j L^{-T}$ and $D = \sum_j M_j$, then compute:
   $$
   \hat\phi \;=\; \operatorname{clamp}\!\left(\frac{\sum_{j=1}^{J}\|L^{-1} g_j\|_2^2}{\sum_{j=1}^{J}\operatorname{tr}\!\bigl(M_j - M_j(2I - D)M_j\bigr)},\;\; 1.0,\;\; 2.5\right).
   $$
3. Form the **tempered Laplace precision** and covariance:
   $$
   H_{\text{temp}} \;=\; \frac{1}{\hat\phi} H_{\text{data}} + \Lambda \;=\; L_{\text{temp}} L_{\text{temp}}^T, \qquad \Sigma_\psi \;=\; H_{\text{temp}}^{-1},
   $$
   and let $\Sigma$ be the $N \times N$ project submatrix of $\Sigma_\psi$.

### Shortlist Selection

1. Draw $M = 4000$ samples by drawing $z^{(s)} \sim \mathcal{N}(\mathbf{0}, I_{N+1})$, solving $L_{\text{temp}}^T \delta^{(s)} = z^{(s)}$, and setting $\theta^{(s)} = \hat\theta + \delta^{(s)}_{1:N}$.
2. For each sample, rank the room. Let
   $$ q_p = \frac{1}{M}\sum_{s=1}^{M} \mathbf{1}\bigl[\text{rank}_s(p) \le 3\bigr] $$
   be the marginal probability that $p$ is truly in the top 3. Note $\sum_p q_p = 3$.
3. **Finalists** are the 4 projects with the highest $q_p$ (tie-break by $\hat\theta_p$). Add the 5th highest $q_p$ project if expected Top-3 capture $\frac{1}{3}\sum_{p \in \text{Top4}} q_p < 0.95$. Never exceed 5, because panel time is fixed.

Selecting by $q_p$ rather than by $\hat\theta$ matters: a project with a middling point estimate but high uncertainty may deserve a slot over a slightly higher but well-measured one. In simulations, the tempered Laplace estimate predicts actual Top-4 capture to within $< 1\%$, and whenever the 95% threshold stops at 4 finalists, actual Top-3 capture is 94%–100%.

### Tuned Hyperparameters

| Parameter | Value | Role |
| :--- | :---: | :--- |
| $\lambda, \lambda_\beta$ | `0.30, 1.0` | Gaussian prior precisions on $\theta_p$ and order drift $\beta_0$ |
| $w$ | `0.75` | Plackett-Luce podium weight |
| $\sigma_\gamma$ | `0.75` | Prior SD for judge reliability $\gamma_j \in [0, 1]$ |
| $a_\tau, b_\tau$ | `10.0, 7.5` | Gamma prior on $\tau_j > 0$ (mode $\tau_0 = 1.2$) |
| $\phi_{\max}, M$ | `2.5, 4000` | Variance inflation clamp and final Monte Carlo draw count |
| Tier 1 / Tier 0 | `v < 3` / `w >= 35 min` | Minimum views (1st priority); post-min anti-starvation (2nd priority) |
| $\varepsilon, \alpha_{\text{anchor}}, \alpha_{\text{pos}}, \eta_{\text{new}}$ | `0.01, 0.40, 0.15, 0.10` | Tier 2 floor, top-anchor boost, positioning floor, unseen-pair bonus |
| $\lambda_u, \lambda_v$ | `2.0, 1.0` | Challenge BLUP ridge penalties |

## Challenge Scoring

Hackathon Challenge entries are ranked **within each room** from the 0–3 rubric scores using a **size-adaptive advancement rule**:

* If a challenge has **25 or more total entries** across both rooms, advance the **top 3 per room** (up to 6 finalists).
* Otherwise (fewer than 25 total entries), advance the **top 2 per room** (up to 4 finalists).
* If a room has fewer entries than its cap, all advance.

For each rated entry define $y_{jcp} = I_{jcp} + X_{jcp} \in \{0, 1, \dots, 6\}$. Within each room, fit **one joint ridge regression (room-pooled BLUP)** across all Hackathon Challenges $c \in \{1, \dots, C\}$ simultaneously so judge leniency $u_j$ is pooled across every challenge judge $j$ rates:

$$
\min_{\mu,\,u,\,v}\; \sum_{(j,c,p)} \bigl(y_{jcp} - \mu_c - u_j - v_{c,p}\bigr)^2 \;+\; \lambda_u \sum_{j=1}^{J} u_j^2 \;+\; \lambda_v \sum_{(c,p)} v_{c,p}^2,
$$

with $\lambda_u = 2.0$ and $\lambda_v = 1.0$, solved directly via Cholesky on the normal equations $A^T A x + P x = A^T y$. Pooling $u_j$ across challenges gives accurate leniency estimates even for sparse challenges with only a few entrants. Entries within each challenge and room are ranked by $\hat v_{c,p}$, with ties broken by higher mean Execution $\bar X_{c,p}$, then by the track model's $\hat\theta_p$.

> [!NOTE]
> Scores are only compared **within a room**. Comparing a General entry against a Theme entry is left to the human challenge panel, which sees both side by side. This is what makes the cross-room split fair without cross-room calibration.

A team that entered several challenges is rated on each separately, so one visit can record several rubric answers.

### Disqualification Flag

If **two or more distinct judges** rate an entry's Integration as `0` (None / Superficial) for a challenge, the entry is flagged for an organizer check before prizes are announced. As with absent reports, requiring agreement filters out a single judge's misjudgment: with a 10% independent false-flag rate per judge, two or more flags from three judges happen only about 2.8% of the time by chance.

## Phase 3: Finals

### Track Finals

A panel of fresh evaluators (organizers or judges who have not seen these projects) visits the room's 4 to 5 finalists and decides 1st, 2nd, and 3rd. The panel moves as a unit and takes one lock per table.

### Challenge Finals

A small challenge panel visits the finalists for each Hackathon Challenge—4 finalists (2 per room) for challenges under 25 total entries, or 6 finalists (3 per room) for challenges with 25 or more total entries—and picks the winner. Sponsor Challenge winners are decided by the sponsor and are outside this system.

### Finals Scheduling

A project can be a finalist for its track **and** several challenges, so panels compete for the same tables. Panels claim tables through the same lock router, picking the unlocked, unvisited finalist with the **most remaining demand** (the most other panels still needing it), which is the standard most-constrained-first heuristic for this kind of open-shop scheduling.

With visit time $\tau$ (5 minute pitch plus 1 minute walk gives $\tau = 6$), a panel $\pi$ needing tables $F_\pi$ and a table $t$ needed by $d_t$ panels, the finals cannot finish before

$$
T_{\min} \;=\; \tau \cdot \max\Bigl(\max_\pi |F_\pi|,\; \max_t d_t\Bigr).
$$

## Phase 4: Wrap-Up

Organizers confirm each panel's result, resolve disqualification flags, and finalize slides. Admin tooling should show the track results, each challenge's results, and every flagged entry in one place.

---

## Data Model Reference

### `judgeInfo`

One row per judge or sponsor representative (unique on `userId`).

| Field | Type | Description |
| :--- | :--- | :--- |
| `userId` | `string` | Foreign key to `user`. |
| `track` | `EventTrack?` | `GENERAL` or `THEME`. Required for track judges. |
| `sponsorAssignment` | `string?` | Foreign key to `challenge`. Set for sponsor representatives. |
| `isPresent` | `boolean` | Whether the judge has checked in. Only present judges should be routed. |

### `challenge`

| Field | Type | Description |
| :--- | :--- | :--- |
| `id` / `name` / `description` | `string` | Identity and display. |
| `isSponsor` | `boolean` | `true` for Sponsor Challenges (no rubric), `false` for Hackathon Challenges. |

### `project` (judging fields)

| Field | Type | Description |
| :--- | :--- | :--- |
| `track` | `EventTrack?` | The room the team is judged in. |
| `challengeIds` | `string[]?` | Challenges the team entered. |
| `location` | `string?` | Table location. |
| `currentJudgeId` | `string?` | Lock holder. |
| `judgeLockExpiresAt` | `timestamp?` | Lock lease expiry. |
| `isAbsent` | `boolean` | Routing is paused for this table. |

### `projectVisit`

| Field | Type | Description |
| :--- | :--- | :--- |
| `judgeId` | `string` | The visiting judge. |
| `currentProjectId` | `string` | The visited project. |
| `previousProjectId` | `string?` | The comparison baseline (null for a judge's first table). |
| `rating` | `integer?` | Comparison result, `-2`, `-1`, `+1`, `+2`. |
| `comment` | `string?` | Private note. |
| `challengeRatings` | `json?` | Rubric answers keyed by challenge ID. |
| `type` | `ProjectVisitType` | `TRACK` or `SPONSOR`. |
| `status` | `ProjectVisitStatus` | `BUSY`, `COMPLETED`, or `ABSENT`. |

### `judgePodium`

| Field | Type | Description |
| :--- | :--- | :--- |
| `judgeId` / `projectId` | `string` | The judge and the project they ranked. |
| `rank` | `integer` | 1 to 4. Unique per judge, and a project may appear once per judge. |

### Needed but not yet modelled

| Need | Why |
| :--- | :--- |
| Finals visit types and results | `ProjectVisitType` has only `TRACK` and `SPONSOR`; finals need their own types plus a table recording each panel's 1st, 2nd, and 3rd. |
| Panels | Finals evaluators are groups, not single judges. |
| Phase and timer configuration | Phase start and end times drive the router cutoffs. |
| Ranking snapshots | Caching $\hat\theta$, $q_p$, and shortlists keeps the router and dashboard fast and auditable. |
| Visit uniqueness | A unique index on (`judgeId`, `currentProjectId`) would prevent duplicate visits. |
| Rubric shape | `challengeRatings` is typed `Record<string, number>`, but each challenge needs two values (`integration`, `execution`). |

## Authorization

| Role | Grant | Used for |
| :--- | :--- | :--- |
| `judge` | `judging:participate` | Lock, visit, absent, and submit actions. |
| `volunteer` | `judging:view` | Read-only monitoring. |
| `admin` | `judging:manage`, `judging:view` | Dashboard, overrides, shortlists. |

Every action follows the standard guard order from [auth.md](./auth.md#enforcing-access-in-code). Sponsor roles (`bronze_sponsor`, `silver_sponsor`, `gold_sponsor`) currently hold no `judging` grant, so sponsor routing has no permission to use yet.

## Native Ranking Engine (C23 / WebAssembly)

The statistical solvers described in [Ranking Model](#ranking-model) and [Challenge Scoring](#challenge-scoring) are implemented as a freestanding C23 library in `native/judging/` compiled to `wasm32` (`native/judging/build/judging.wasm`) against [OpenLibm](../native/judging/third_party/openlibm). The module has zero host imports, no internal heap allocation, and no mutable global state; every entry point is pure, deterministic, and operates over caller-provided scratch memory.

### File Mapping

| File | Responsibility / Design Section |
| :--- | :--- |
| [`native/judging/include/judging.h`](../native/judging/include/judging.h) | Public `wasm32` C ABI: struct layouts, `static_assert` offset checks, status codes, and exported function declarations. |
| [`native/judging/src/track_model.c`](../native/judging/src/track_model.c) | [Comparison Likelihood](#comparison-likelihood) (cancellation-free ordered logistic + exact derivatives), [Podium Likelihood](#podium-likelihood) (Plackett-Luce softmax), input validation, and per-judge score/Hessian assembly. |
| [`native/judging/src/track_ranking.c`](../native/judging/src/track_ranking.c) | [Fitting (Alternating Exact Newton)](#fitting-alternating-exact-newton) and [Tuned Hyperparameters](#tuned-hyperparameters) defaults (`track_fit`, `track_config_default`, `track_fit_scratch_bytes`). |
| [`native/judging/src/uncertainty.c`](../native/judging/src/uncertainty.c) | [Calibrated Uncertainty ($\hat\phi$ Variance Inflation)](#calibrated-uncertainty-hatphi-variance-inflation) and [Shortlist Selection](#shortlist-selection) (`track_uncertainty`, `uncertainty_config_default`, `track_uncertainty_scratch_bytes`). |
| [`native/judging/src/challenge_blup.c`](../native/judging/src/challenge_blup.c) | [Challenge Scoring](#challenge-scoring) and [Disqualification Flag](#disqualification-flag): room-pooled BLUP normal equations, tie-breaking order, size-adaptive advancement, and zero-integration flags (`challenge_blup`, `blup_config_default`, `challenge_blup_scratch_bytes`). |
| [`native/judging/src/linalg.c`](../native/judging/src/linalg.c) | Dense row-major Cholesky factorization, forward/backward triangular solves, and lower-triangular inversion used by Newton steps, variance inflation, covariance inversion, and BLUP normal equations. |
| [`native/judging/src/prng.c`](../native/judging/src/prng.c) | Deterministic `xoshiro256**` PRNG (seeded via `splitmix64`) and Box-Muller $\mathcal{N}(0, 1)$ sampler for Monte Carlo shortlist draws. |
| [`native/judging/src/sort.c`](../native/judging/src/sort.c) | Stable bottom-up merge sort for shortlist and challenge entrant ordering. |
| [`native/judging/src/abi.c`](../native/judging/src/abi.c) | Host introspection exports (`abi_version`, `struct_size`, `heap_base`, `status_string`). |
| [`native/judging/src/mem.c`](../native/judging/src/mem.c) | Freestanding `memcpy`, `memmove`, `memset`, and `memcmp` intrinsics required under `-nostdlib`. |
| [`native/judging/src/internal.h`](../native/judging/src/internal.h) | Private declarations, scalar math helpers, and the 8-byte aligned scratch-arena bump allocator shared by sizing and solver routines. |
| [`native/judging/Makefile`](../native/judging/Makefile) | Build and test targets (`make`, `make openlibm`, `make test`, `make clean`). |
| [`native/judging/test/verify.ts`](../native/judging/test/verify.ts) | Bun numerical verification harness checking ABI invariants and all solvers against independent JavaScript references. |

### Host Integration & Build

* **Memory & scratch protocol:** Call `heap_base()` to locate free linear memory after static data and stack. Before invoking any solver, query its matching `*_scratch_bytes()` export and pass an 8-byte aligned scratch buffer of at least that size.
* **Build and verify:** Run `make -C native/judging test` to compile `build/judging.wasm` (building OpenLibm first if needed) and execute `test/verify.ts`.

---

## Implementation Status

| Piece | Status |
| :--- | :--- |
| Schema (`judgeInfo`, `challenge`, `project`, `projectVisit`, `judgePodium`) | Done |
| Lock, unlock, absent, and submit actions | Prototype, with defects below |
| Router, ranking model, shortlists | Not started |
| Podium, finals, and Phase 4 flows | Not started |
| Admin actions and dashboard | Not started (`admin.ts` is empty) |

### Defects in `judge.ts`

| Severity | Issue | Location |
| :--- | :--- | :--- |
| **Critical** | Updates to `project` and `projectVisit` have **no `where` clause** in `startJudgingProject`, `unlockProject`, `markProjectAbsent`, and `judgeProject`. Each call locks, unlocks, or marks absent **every project** and rewrites **every visit** to `COMPLETED` or `ABSENT`. | [L58](../app/actions/judging/judge.ts#L58), [L110](../app/actions/judging/judge.ts#L110), [L164](../app/actions/judging/judge.ts#L164), [L249](../app/actions/judging/judge.ts#L249) |
| **Critical** | `judgeProject` updates the visit with `where currentProjectId` only, so it overwrites every judge's visit to that project. It must also filter by `judgeId` and `status = BUSY`. | [L253-L261](../app/actions/judging/judge.ts#L253-L261) |
| High | The lock check is read-then-write, so two judges can acquire the same table at once. Use the atomic conditional update described in [Table Locks](#table-locks). | [L50-L67](../app/actions/judging/judge.ts#L50-L67) |
| High | `judgeProject` requires the **previous** project to still be locked by the judge, but it was released when that judge finished it. The check fails for every judge after their first table. | [L244-L246](../app/actions/judging/judge.ts#L244-L246) |
| High | `judgeProject` never sets `status = COMPLETED`, and it releases the lock, so a following `unlockProject` call fails its ownership check. The two actions are not composable; merge "submit" and "release" into one transaction. | [L248-L262](../app/actions/judging/judge.ts#L248-L262) |
| High | One report marks a project absent immediately (the `TODO` asks about two). Under the 2-strike rule, derive absence from the count of distinct judges with `ABSENT` visits. | [L162-L172](../app/actions/judging/judge.ts#L162-L172) |
| Medium | `previousProjectId` is supplied by the client. Derive it on the server from the judge's last `COMPLETED` visit. | [L175-L187](../app/actions/judging/judge.ts#L175-L187) |
| Medium | No Zod validation of `rating` or `challengeRatings`, contrary to the repo's action conventions. | [L175-L187](../app/actions/judging/judge.ts#L175-L187) |
| Medium | Sessions are read without `disableCookieCache`, which the auth rules require for state-changing requests. | [L18-L20](../app/actions/judging/judge.ts#L18-L20) |
| Medium | `challenge` has no entry in `db/relations.ts` and `judgeInfo` has no relation to it, so `db.query.challenge` and relational joins do not work. `project.challengeIds` is a plain array with no referential integrity. | `db/relations.ts` |
| Low | The sponsor flow is unreachable: `startJudgingProject` requires `judgeInfo.track`, and sponsor roles lack `judging:participate`. | [L33-L35](../app/actions/judging/judge.ts#L33-L35) |
| Low | `isPresent` is never checked, and `startJudgingProject` always writes `type = TRACK` by default. | [L24-L35](../app/actions/judging/judge.ts#L24-L35) |

## Open Questions

| # | Question |
| :--- | :--- |
| 1 | **Finals duration and panel size:** 25 or 30 minutes, and 3 or 5 panelists? Can a 6-table challenge panel fit? |
| 2 | **Panel decision rule:** consensus discussion, or each member submits a full ranking aggregated by Borda count? |
| 3 | **Sponsor Challenge winners:** chosen by the sponsor outside the app, or recorded here? |
| 4 | **Flagged entries:** should an entry flagged for `Superficial / None` be removed from challenge finals before Phase 3, or only reviewed in Phase 4? |
| 5 | **Sponsor permissions:** which role and grant do sponsor representatives use for routing? |
| 6 | **Absent-team recovery:** how do the 2 absent strikes interact with a team that returns after the flag is set? |

## References and Inspirations

* Thurstone, L. L. (1927). *A law of comparative judgment.* Psychological Review.
* Bradley, R. A. and Terry, M. E. (1952). *Rank analysis of incomplete block designs: I. The method of paired comparisons.* Biometrika.
* Luce, R. D. (1959), *Individual Choice Behavior*; Plackett, R. L. (1975). *The analysis of permutations.* JRSS C. (the Plackett-Luce ranking model)
* McCullagh, P. (1980). *Regression models for ordinal data.* JRSS B. (ordered logistic responses)
* Varin, C., Reid, N., and Firth, D. (2011). *An overview of composite likelihood methods.* Statistica Sinica. (judge-clustered variance inflation $\hat\phi$)
* Chen, X., Bennett, P. N., Collins-Thompson, K., and Horvitz, E. (2013). *Pairwise ranking aggregation in a crowdsourced setting.* WSDM. (Crowd-BT, judge reliability in pairwise ranking)
* [Gavel](https://github.com/anishathalye/gavel) by Anish Athalye, an open-source hackathon judging system built on pairwise comparison.
* Kalyanakrishnan, S., Tewari, A., Auer, P., and Stone, P. (2012). *PAC subset selection in stochastic multi-armed bandits.* ICML. (LUCB, adaptive top-*K* identification)
* Henderson, C. R. (1975). *Best linear unbiased estimation and prediction under a selection model.* Biometrics. (BLUP for the leniency model)
