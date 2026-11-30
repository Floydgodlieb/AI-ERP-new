# Marketing proposal — campaign attribution in Helder

Prepared by Anastasia · 30 November 2026

Status — Proposal for Tijn’s PRD review and Floyd’s technical assessment. Campaign tracking and sales-entry commands described here are proposed functionality.

## Concept

Let the operator optionally record the marketing campaign or channel associated with a sale. Helder saves the source with the approved sales document and provides a small report of sales documents and their value by campaign.

Example request is “Prepare a sales invoice for Acme for three chairs from our Instagram Spring campaign.” The proposal shows the customer, product, quantity, catalogue price, channel and campaign. The operator reviews and approves it before a draft sales invoice is created. Posting remains a separate action under Helder’s existing controls.

## Fit with Helder

Helder is a local-first program using a Node server and SQLite database, with optional local Ollama and deterministic fallbacks. This extension should follow the existing principle that AI prepares proposals and the deterministic core applies approved changes.

The earlier concept described confirmed sales orders. Helder’s documented transaction workflow currently centres on invoices. The proposed first version therefore uses sales invoices, subject to team agreement. A future sales-order module could carry the same attribution if the team adds it.

Campaign information is entered by the operator. No external ad-platform connection is required.

## Proposed first version

- Optional campaign and channel fields on the sales-invoice proposal and manual entry form.
- An agreed local list of campaigns/channels. Ambiguous names prompt a selection. Missing information remains unknown.
- Review shows the source before approval. The operator can correct it before applying the proposal.
- The validated core saves the approved source and invoice link together in one transaction and records the action in the audit log.
- A local report or export groups posted sales invoices by campaign/channel for a chosen invoice-date range.

The chat/command-bar sales-entry capability and attribution fields need implementation assessment. Manual capture can be the first delivery step if natural-language entry requires additional work.

## Reporting definitions

| Measure | Proposed definition |
| --- | --- |
| Invoice count | Count distinct posted sales invoices in the selected invoice-date range |
| Sales value before VAT | Posted sales value before VAT, less posted sales credit notes in the selected range, linked to the original invoice’s attribution |
| Unknown-source share | Posted sales invoices without a campaign divided by all posted sales invoices in the range |
| Draft documents | Display separately and exclude from posted-sales measures |

Use Helder’s existing accounting definitions, integer-cent arithmetic and reporting path. Floyd should verify the journal-to-document join, credit-note handling and base-currency treatment. Label the report as invoiced sales, rather than paid sales. Recognised revenue follows the approved accounting definition.

One operator-reported campaign per invoice is proposed for the first version. Channel can be supplied independently. An omitted campaign remains unknown. Multiple-touch attribution requires a separate design.

## Business value and limits

The report helps an owner compare sales associated with campaigns and identify missing source information. It records what the operator reports and does not establish that a campaign caused a sale. ROI, ROAS and conversion rates require spend, exposure or lead data that this proposal does not introduce.

## Acceptance checks

1. Explicit campaign/channel appears in review and is saved against the correct approved draft invoice.
2. An omitted source stays unknown and does not block an otherwise valid invoice.
3. Ambiguous campaign names require selection before the proposal is applied.
4. Rejection creates no invoice or attribution record.
5. Attribution persists after restart and is traceable through the approved document and audit event.
6. Posting includes the invoice exactly once in the report. Drafts remain separate.
7. Credit notes reduce sales value correctly and inherit the original invoice’s attribution.
8. Report totals agree with the underlying posted accounting records for the same dates and currency.
9. Manual entry and AI-assisted entry use the same validation. The manual route remains usable with Ollama off.

Use synthetic customers, two campaigns and a few sales invoices and credit notes. This feature has not yet been tested or implemented as part of this proposal.

## Handoff and decisions

Anastasia prepares the marketing use case, sample campaigns, expected outcomes and report labels. Tijn decides whether and when to include it in the updated PRD. Floyd assesses the schema, core functions, reporting joins and blueprint changes. Coordinate AI extraction and interface work with Marija.

Confirm the invoice-based first version, campaign/channel lists, handling of attribution corrections on posted invoices, and delivery priority. Posted history must retain Helder’s immutability guarantees. Any correction needs the team’s agreed append-only mechanism.

## References

- [Helder README](../README.md)
- [Current PRD](prd.html)
- [Architecture contract](ARCHITECTURE.md)
