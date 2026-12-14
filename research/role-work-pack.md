# Marija and Anastasia: short validation work pack

**Status:** working draft for team discussion. The PRD owner decides whether campaign attribution enters the PRD; this document does not approve the feature.

## Evidence and time constraint

The team reports that one company has replied to its outreach so far. That is useful input from one company, not evidence that the same need is common across small businesses. The forum scan is also exploratory and self-selected. Do not invent a quote, a result, or a customer requirement. Add only what the respondent actually said, with their permission, and leave the company unnamed in this public repository.

Given the limited time, use the reply already received for one short follow-up if possible. If there is no time for another conversation, document the one response and the remaining questions; do not describe the idea as validated. See the [forum research scan](https://github.com/Floydgodlieb/AI-ERP-new/blob/codex/forum-research-scan-2026-12-14/research/forum-scan-2026-12-14.md), [marketing proposal](https://github.com/Floydgodlieb/AI-ERP-new/blob/main/docs/MARKETING-PROPOSAL.md), and [PRD](https://github.com/Floydgodlieb/AI-ERP-new/blob/main/docs/prd.html).

## Anastasia — marketing use case and reporting

### Use-case hypothesis

A small-business operator may want to record which campaign or channel they associate with a sale, then see posted invoiced sales grouped by that label. This records the operator's attribution; it does not prove that the campaign caused the sale. Campaign attribution is still a proposal, not a decided requirement.

### Illustrative campaign examples

These are fictional examples for a demo and discussion, not campaigns reported by the company that replied.

| Example business | Campaign label | Channel | Goal to ask about |
| --- | --- | --- | --- |
| Coffee shop or roaster | Winter tasting week | Instagram | Would the owner want to compare the invoiced sales they associate with the event? |
| Chocolatier | Holiday gift-box pre-orders | Newsletter | Would tracking the campaign on each sale help with follow-up or planning? |
| Coffee shop | Bring-a-friend offer | In-store | Would the owner use a channel label, a campaign label, both, or neither? |

Do not put made-up sales totals, customer counts, spend, conversion rates, ROI, or ROAS beside these examples. Use synthetic invoices only if a numeric demo is needed, and label the data as fictional.

### Minimal follow-up questions for the one respondent

Ask only what fits in a 10-minute conversation or a short written reply:

1. Do you currently run promotions or campaigns? Can you describe one recent example?
2. How, if at all, do you record where a sale came from today?
3. Would seeing sales by campaign or channel help you make a specific decision? Which one?
4. What information would you want on that report, and what would be unnecessary?
5. Would selecting a campaign on an invoice fit your workflow? What might make the label unreliable?

Record the date, role (without personal details), the respondent's words or a faithful summary, and any permission given to quote them. Separate their answer from our interpretation.

### Proposed report labels and definitions

Use the definitions in the existing marketing proposal unless Tijn changes them:

- **Campaign** and **channel**: operator-selected labels; one campaign per invoice in the first proposal, with channel optional and recorded separately.
- **Period**: invoice-date range selected for the report.
- **Posted invoice count**: distinct posted sales invoices in that date range.
- **Invoiced sales before VAT**: posted sales before VAT, less posted sales credit notes in the selected range. A credit note follows the original invoice's campaign label under the proposal.
- **Unknown source share**: posted sales invoices without a campaign divided by all posted sales invoices in the range.
- **Draft documents**: shown separately and excluded from posted-sales measures.

Label the total **invoiced sales**, not paid sales or recognised revenue. The report can describe sales associated with a label; it cannot establish causation. ROI, ROAS, conversion and repeat-customer metrics need data this proposal does not add. Floyd should check the journal/document join, credit-note treatment, base-currency totals and the rule for correcting attribution after posting before implementation.

### Expected product outcome

A user can select or leave unknown a campaign/channel on a proposed or manually entered sales invoice; review and correct the value; approve it into a draft invoice; and later see only posted invoices in the report, with credit notes treated consistently. These are proposed outcomes to assess, not implemented or tested results.

## Marija — AI-assisted entry coordination

### Example workflow to discuss with Floyd

Use the sales-entry example from the marketing proposal: “Prepare a sales invoice for Acme for three chairs from our Instagram Spring campaign.” The interface should show the proposed customer, product, quantity, price, campaign and channel for review. The example is illustrative; it does not imply the feature is already implemented.

1. The user enters a request or document through a supported input route.
2. Helder prepares a proposal using only information stated in the input and known catalogue data. It does not guess a campaign or channel from the customer or timing.
3. The review shows the source and relevant fields, checks, and uncertainties. If a campaign name is ambiguous, ask the user to select one; if no campaign is stated, leave it unknown.
4. The user can correct, approve or reject the proposal. Approval creates a draft sales invoice; posting remains a separate human action.
5. Manual entry remains available. The same deterministic validation applies with the local model on or off.

### Acceptance scenarios for discussion

- An explicitly named campaign appears in the review and is saved with the approved draft invoice.
- No stated campaign remains unknown; the system does not infer one.
- Two similar campaign names trigger a selection instead of a guess.
- Rejecting a proposal creates no invoice or campaign attribution.
- The user can review and correct campaign/channel values before approval.
- Posting and reporting follow the approved proposal's accounting controls; drafts are not counted as posted sales.
- A credit note reduces the correct campaign's sales value under the agreed attribution rule.

These are review scenarios, not tests run. Do not use the respondent's real invoices or other confidential data in GitHub. If a demo is needed, use the repository's synthetic samples. Current product documentation says scanned images/photos are not read; do not promise OCR, external advertising integrations, multi-touch attribution or automatic posting as part of this proposal.

### Marija and Floyd handoff

Marija: compare this workflow with the current Inbox and command-entry behavior; note which fields and review steps already exist and which would be new. Ask the respondent only about the document or command they actually use and what they need to verify.

Floyd: assess the proposal schema, campaign/channel storage, ambiguity handling, audit trail, local fallback, and report joins. Flag how a posted invoice's attribution can be corrected without weakening immutable posted history. Do not start implementation from this draft before Tijn's scope decision.

## Small, time-boxed team finish

If time is very short, split the remaining work this way:

1. **Anastasia (10 minutes):** ask the five questions above, or summarize the one reply already received. Fill in only observed answers; mark the rest “not asked.”
2. **Marija (10 minutes):** compare the proposed workflow with the current app and list existing behavior versus gaps.
3. **Together (10 minutes):** send Tijn the evidence, limitation and one decision request: should campaign attribution proceed to the PRD, and if so, which first-version labels and correction rule should be used? Ask Floyd to assess feasibility after that scope decision.

If another interview is not feasible, stop outreach for this deliverable and state the limitation plainly. One reply plus desk research can support a useful prototype discussion, but it cannot validate market-wide demand.
