# Dutch localisation spec (2026)

> Read the VERIFICATION section at the bottom first: where it corrects the spec, the correction wins.

# Helder — NL localisation spec, tax year 2026 (researched 2026-11-16)

Confidence tags: [H] read on primary source, [M] secondary source/derived, [L] unconfirmed. Amounts EUR.

## 1. BTW rates 2026
| Rate | Applies to | 2026 notes |
|---|---|---|
| 21% | Everything not exempt/9%/0% | **Logies (hotel, holiday let) moved 9→21% on 1 Jan 2026** [H]; all-in prices must be split (breakfast etc. stays 9%) |
| 9% | Food, water, medicines/aids, books/periodicals, art/antiques, sierteelt; services: bike/shoe/clothing repair, hairdresser, certain home work, **camping pitches**, culture/recreation entry, performing artists, sport/swimming, passenger transport, e-books, news sites | Culture/media/sport stay 9% [M] |
| 0% | Export, intra-EU supplies, customs warehouse, international passenger transport by air/sea | Invoice must show 0% applied |
| Exempt | Art. 11 Wet OB sectors (care, education, finance, insurance…) | Not on the return; no input deduction |
| 13% forfait | Sports canteen only (rubriek 1c) | ignore in MVP |

1 Jan 2027: no BTW rate change found (balloon rides 9→21% planned 2028; sierteelt decision postponed) [L, pending parliament].

## 2. BTW-aangifte
| Rub. | Label | Base | Tax | Content |
|---|---|---|---|---|
| 1a | Leveringen/diensten belast met hoog tarief | Y | Y | NL sales 21% |
| 1b | … laag tarief | Y | Y | NL sales 9% |
| 1c | … overige tarieven, behalve 0% | Y | Y | 13% canteen forfait only |
| 1d | Privégebruik | Y | Y | **Only in last return of the year**; private-use correction |
| 1e | … belast met 0% of niet bij u belast | Y | – | Domestic 0% + sales where VAT is reverse-charged to buyer. Not export/ICL. Exempt sales are not reported |
| 2a | Leveringen/diensten waarbij de btw naar u is verlegd | Y | Y | Domestic reverse charge received (+ EU services on immovable property) |
| 3a | Leveringen naar landen buiten de EU (uitvoer) | Y | – | Goods export, customs warehouse |
| 3b | Leveringen naar of diensten in landen binnen de EU | Y | – | ICL goods + EU B2B services; must equal ICP total |
| 3c | Installatie/afstandsverkopen binnen de EU | Y | – | Non-OSS distance sales (>€10,000), installation |
| 4a | Leveringen/diensten uit landen buiten de EU | Y | Y | Art. 23 imports + non-EU services; no rate split |
| 4b | Leveringen/diensten uit landen binnen de EU | Y | Y | ICV goods + EU services; no rate split |
| 5a | Verschuldigde btw (rubrieken 1 t/m 4) | – | Y | Σ tax 1a…4b (computed) |
| 5b | Voorbelasting | – | Y | Deductible NL VAT + self-assessed 2a/4a/4b |
| 5c | Subtotaal | – | Y | 5a − 5b [M] |
| 5d | Vermindering volgens KOR | – | Y | Legacy (pre-2020) → 0 [M] |
| 5e / 5f | Schatting vorige aangifte(n) / deze aangifte | – | Y | Permit-only → 0 [M] |
| 5g | Totaal te betalen / terug te vragen | – | Y | Result [M] |

Rules [H]: all amounts **whole euros, rounding allowed in taxpayer's favour**; negatives carry a minus sign. Implementation: sum unrounded ledger amounts per rubriek, then `floor` tax of 1a–4b, `ceil` 5b; book the cents difference to 4590 at settlement. Credit notes and bad-debt relief (at latest 1 year after due date) go negative in the original rubriek (base and tax). Input VAT is claimed in the period the invoice is received (invoice basis), paid or not. Nil return still mandatory.

| Frequency | Condition | Filing AND payment deadline |
|---|---|---|
| Quarter (default) | — | Last day of month after quarter: 30 Apr, 31 Jul, 31 Oct 2026, **31 Jan 2027** |
| Month | On request, or imposed after late filing/payment (no € threshold on BD page) | Last day of following month |
| Year | <€1,883 VAT/yr, no art. 23 licence, natural persons only (so **never a B.V.**), each intra-EU flow ≤€10,000 | Before 1 April (31 Mar 2027 for 2026) |

Payment counts when credited on NL04 RABO 0200 1122 44 (Belastingdienst, since 1 May 2026) with betalingskenmerk. No weekend shift published (31 Oct 2026 = Saturday, 31 Jan 2027 = Sunday) → warn 3 working days ahead. Suppletie: net error ≤€1,000 → next return; >€1,000 → Suppletie btw form.

## 3. Transaction → rubriek
| Transaction | Base | Tax | 5b | Other |
|---|---|---|---|---|
| Domestic sale 21 / 9 | 1a / 1b | 1a / 1b | – | |
| Domestic sale 0% | 1e | – | – | |
| Domestic reverse-charge sale | 1e | – | – | Invoice "btw verlegd" + buyer btw-id |
| Intra-EU supply of goods | 3b | – | – | ICP (goods), by invoice date |
| Intra-EU B2B services | 3b | – | – | ICP (services), by performance period; skip if exempt/0% in buyer country |
| Export goods outside EU | 3a | – | – | Keep export proof |
| Services to non-EU business | not reported [L] | – | – | Make configurable |
| Domestic purchase | – | – | Y | |
| Intra-EU acquisition of goods | 4b | 4b (NL rate) | Y | |
| B2B services from EU supplier | 4b | 4b | Y | Immovable-property services → 2a |
| Services from non-EU supplier | 4a | 4a | Y | |
| Import with art. 23 | 4a | 4a | Y | |
| Import without art. 23 | – | – | Y (customs VAT) | |
| Domestic reverse-charge purchase | 2a | 2a | Y | |
| Exempt supply | not reported | – | – | Related input VAT non-deductible |
| Private use | 1d | 1d | – | Q4/December return only |

5b applies only to the deductible share (taxed use). Not deductible: horeca food/drink, staff benefits >€227 p.p./yr, foreign VAT.

## 4. ICP
Per customer: EU VAT-ID + period total, split goods / services / simplified ABC, plus call-off stock transfers [H/M]. Total = rubriek 3b for the same period. Goods: quarterly only if ≤€50,000 goods per quarter in the current and previous 4 quarters, otherwise monthly; services month/quarter; yearly by permit. Due within 1 month after period end [M, 2017 BD notes]. Nothing supplied → no filing. Corrections in next ICP. ViDA will replace it with per-invoice reporting (2030).

## 5. KOR
Turnover ≤€20,000 per calendar year, NL-established, any legal form (incl. B.V., V.O.F.) [H]. Effect: no VAT charged or shown, no deduction, no returns. Exceeding: VAT applies from the breaching transaction, deregister immediately; since 2025 no 3-year lock-in, re-entry blocked for rest of year + next year [M]. Helder: company flag `vat_scheme=KOR` disables VAT lines and the return.

## 6. Factuureisen
Mandatory [H]: seller + buyer legal name and physical address (no PO box); seller btw-id; KVK number; invoice date; sequential unique number (one or more series); goods/services description + quantity/extent; supply date or prepayment date; net amount per rate (+ unit price); rate; VAT amount.
| Rule | Value |
|---|---|
| Issue deadline | 15th day of month after supply [H] |
| Simplified invoice | ≤€100 incl. VAT, or a correction; needs date, seller name/address, description, VAT amount or basis, reference to original. Not for ICL, distance sales, cross-border reverse charge [H] |
| Reverse charge | Text **"btw verlegd"** + buyer's btw-id; no VAT charged [H] |
| Intra-EU supply | Both VAT-IDs + 0% indication ("intracommunautaire levering", art. 138 VAT Directive) [M] |
| Credit note | Own number in sequence, must reference original invoice; negative in same rubriek [H/M] |
| VAT rounding | Half-up to cents; per line OR on total, consistently [H] |
| E-invoice | Buyer acceptance; authenticity, integrity, legibility |

## 7. Identifiers
| ID | Format | Validation |
|---|---|---|
| BTW-id | `NL` + 9 digits + `B` + 2 digits (14 chars). B.V./V.O.F.: digits = RSIN. Eenmanszaak (since 2020): random, no BSN | Valid if **either** (a) 11-proef on the 9 digits (legal entities), **or** (b) mod 97: letters→numbers (A=10…Z=35) over full string incl. NL, `int % 97 == 1` (sole proprietors). Checked: NL002455799B11 and NL000099998B57 pass (b) and fail (a) [M] |
| 11-proef | 9 digits | `(9d1+8d2+…+2d8 − d9) mod 11 == 0` |
| RSIN | 9 digits; every KVK-registered entity except eenmanszaak | 11-proef |
| KVK | 8 digits (keep leading zeros); vestigingsnummer 12 digits | Format only; no public checksum [L] |
| IBAN NL | 18 chars: `NL` + 2 check + 4-letter bank + 10 digits | Move first 4 to end, letters→numbers, mod 97 == 1 |
| OIN | 20 digits: 8 prefix + 9 main + `000` (or 8 main + `0000`). Prefix 00000001 RSIN, 00000003 KVK, 00000004 SubOIN | Length/prefix only [H] |

## 8. Chart of accounts
Decimal convention: 0 fixed assets, equity, long-term debt · 1 cash, receivables, payables, tax · 2 suspense · 3 stock · 4 costs · 5/6 cost centres/production (unused) · 7 cost of sales · 8 revenue · 9 financial result, tax.
RGS: code = `B` (balans) or `W` (W&V) + 3-letter segment per level; level 2 hoofdrubriek, 3 rubriek, 4 grootboekrekening, 5 mutatie. Codes may not be altered; own numbering allowed. Current definitive 3.8 [M]; **3.9 beta 12 Oct 2026, definitive planned 11 Dec 2026** [H]. Store `rgs_code` per account (XAF 4.0 needs it).

A asset, L liability, Q equity, R revenue, X expense. RGS codes from a vendor's RGS-mapped standard chart [M]; blank = unverified.
| Code | NL | EN | T | RGS |
|---|---|---|---|---|
| 0230 | Inventaris en inrichting | Fixtures & equipment | A | BMvaBeiVvp |
| 0235 | Afschrijving inventaris | Acc. depr. fixtures | A | BMvaBeiCae |
| 0260 | Vervoermiddelen | Vehicles | A | BMvaTevVvp |
| 0265 | Afschrijving vervoermiddelen | Acc. depr. vehicles | A | BMvaTevCae |
| 0711 | Langlopende banklening | Long-term bank loan | L | BLasSakLvl |
| 0800 | Aandelenkapitaal | Share capital | Q | BEivGokGea |
| 0840 | Algemene reserve | Retained earnings | Q | BEivOvrAlr |
| 0900 | Onverdeeld resultaat | Undistributed result | Q | BEivOreOvw |
| 1000 | Kas | Cash | A | BLimKasKas |
| 1100 | Bank | Bank current account | A | BLimBanRba |
| 1300 | Debiteuren | Accounts receivable | A | BVorDebHad |
| 1310 | Voorziening dubieuze debiteuren | Doubtful-debt allowance | A | BVorDebVdd |
| 1320 | Nog te factureren | Accrued revenue | A | BVorOvaNtf |
| 1335 | Vooruitontvangen van klanten | Customer prepayments | L | BSchVobVob |
| 1370 | Rekening-courant aandeelhouder | Shareholder current account | A | BVorOvrRca |
| 1390 | Vooruitbetaalde kosten | Prepaid expenses | A | BVorOvaVan |
| 1500 | Af te dragen btw 21% | Output VAT 21% | L | BSchBepBtw |
| 1510 | Af te dragen btw 9% | Output VAT 9% | L | BSchBepBtw |
| 1520 | Af te dragen btw verlegd/EU/import | Self-assessed VAT (2a/4a/4b) | L | BSchBepBtw |
| 1530 | Te vorderen btw (voorbelasting) | Input VAT | A | BSchBepBtw |
| 1590 | Btw-afdracht | VAT settlement | L | BSchBepBtw |
| 1600 | Crediteuren | Accounts payable | L | BSchCreHac |
| 1610 | Nog te ontvangen facturen | Goods received not invoiced | L | BSchOpaNto |
| 1650 | Overige te betalen kosten | Accrued expenses | L | BSchOpaNtb |
| 1700 | Te betalen netto lonen | Net wages payable | L | BSchSalNet |
| 1710 | Te betalen loonheffing | Payroll tax payable | L | BSchBepLhe |
| 1720 | Te betalen pensioenpremies | Pension payable | L | BSchOvsStp |
| 1750 | Reservering vakantiegeld | Holiday allowance accrual | L | BSchSalTvg |
| 1790 | Te betalen vennootschapsbelasting | CIT payable | L | BSchBepVpb |
| 2300 | Kruisposten | Cash in transit | A | BLimKruSto |
| 2330 | Tussenrekening betalingen | Payment-provider clearing | A | BVorTusTbt |
| 2350 | Vraagposten | Suspense | L | BSchTusTov |
| 3000 | Voorraad handelsgoederen | Inventory | A | BVrdHanVoo |
| 3090 | Vooruitbetaald op voorraden | Goods in transit/prepaid | A | BVrdVrvVoo |
| 4000 | Brutolonen | Gross wages | X | WPerLesLon |
| 4010 | Sociale lasten | Social security | X | WPerSolPsv |
| 4015 | Pensioenlasten | Pension cost | X | WPerPenPen |
| 4100 | Huur bedrijfspand | Rent | X | WBedHuiBeh |
| 4120 | Gas, water, elektra | Utilities | X | WBedHuiGwe |
| 4200 | Leasekosten auto's | Vehicle lease | X | WBedAutOpa |
| 4300 | Uitgaande vrachtkosten | Outbound freight | X | |
| 4400 | Marketing en reclame | Marketing | X | WBedVkkRea |
| 4450 | Reis- en verblijfkosten | Travel | X | WBedVkkRev |
| 4485 | Afboeking dubieuze debiteuren | Bad-debt expense | X | WBedVkkAdd |
| 4510 | Telefoon en internet | Telecom | X | WBedKanTef |
| 4530 | Kantoorartikelen | Office supplies | X | WBedKanKan |
| 4535 | Software en automatisering | Software/IT | X | WBedKanKoa |
| 4540 | Verzekeringen | Insurance | X | WBedAssOva |
| 4550 | Administratie- en accountantskosten | Accounting fees | X | WBedAeaAea |
| 4580 | Bankkosten | Bank charges | X | WBedAdlBan |
| 4590 | Betalings- en afrondingsverschillen | Payment/rounding differences | X | WBedAdlBet |
| 4599 | Overige kosten | Other costs | X | WBedAlkOal |
| 4870 | Afschrijvingskosten inventaris | Depreciation fixtures | X | WAfsAmvBei |
| 4880 | Afschrijvingskosten vervoermiddelen | Depreciation vehicles | X | WAfsAmvTev |
| 7000 | Kostprijs verkopen | Cost of goods sold | X | WKprInhInh |
| 7100 | Uitbesteed werk / inkoop diensten | Cost of services | X | WKprKuwKuw |
| 7200 | Inkomende vracht en invoerkosten | Inbound freight & duties | X | |
| 7300 | Voorraadverschillen | Inventory adjustments | X | |
| 8000 | Omzet goederen binnenland | Goods revenue NL | R | WOmzGrpGr1 |
| 8010 | Omzet goederen EU | Goods revenue EU | R | |
| 8020 | Omzet goederen export | Goods revenue non-EU | R | |
| 8100 | Omzet diensten | Services revenue | R | |
| 8900 | Verkoopkortingen | Sales discounts | R | WOmzKebVek |
| 9000 | Rentebaten | Interest income | R | WFbeRlmObr |
| 9010 | Rentelasten | Interest expense | X | WFbeOrlRkb |
| 9020 | Koersverschillen | FX differences | X | WFbeWisWis |
| 9700 | Vennootschapsbelasting | Corporate income tax | X | WBelBgrBgr |

Rubriek mapping must come from the tax code on the line, never from the account. V.O.F. overlay: drop 0800/0840/1370/1790/9700; per partner add 0650 Privé-storting (BEivKapPrs), 0651 Privé-opname (BEivKapPro), 0652 Kapitaal vennoot (BEivKapOnd).

## 9. E-invoicing
| Topic | Status Nov 2026 |
|---|---|
| B2G | Government must receive EN 16931 e-invoices since 18 Apr 2019; NLCIUS via Peppol is the format for Dutch government [M] |
| B2B | **No mandate today.** Cabinet letter 11 Sep 2026: domestic B2B e-invoicing 1 Jul 2030, domestic digital reporting 1 Jul 2031, intra-EU e-invoicing + reporting 1 Jul 2030 (ViDA); EN 16931 only; network undecided (Peppol / EU Business Wallet); invoice within 10 days; KOR users exempt; bill due before summer 2027 [M, not law] |

| Identifier | Value |
|---|---|
| Peppol BIS 3 CustomizationID | `urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0` [H] |
| ProfileID | `urn:fdc:peppol.eu:2017:poacc:billing:01:1.0` [H] |
| NLCIUS (= SI-UBL 2.0) CustomizationID | `urn:cen.eu:en16931:2017#compliant#urn:fdc:nen.nl:nlcius:v1.0` [M] |
| Scheme IDs | 0106 KVK, 0190 OIN, 9944 NL VAT (EAS/EndpointID only; not in ICD list). VAT number goes in `PartyTaxScheme/CompanyID` prefixed `NL` |

Minimal UBL 2.1 Invoice [H]: `CustomizationID, ProfileID, ID, IssueDate, InvoiceTypeCode (380; credit 381), DocumentCurrencyCode`; `AccountingSupplierParty/Party` and `AccountingCustomerParty/Party` each with `EndpointID@schemeID, PostalAddress/Country/IdentificationCode, PartyLegalEntity/RegistrationName`; `TaxTotal/TaxAmount` (+ `TaxSubtotal` per category/rate); `LegalMonetaryTotal/{LineExtensionAmount, TaxExclusiveAmount, TaxInclusiveAmount, PayableAmount}`; `InvoiceLine/{ID, InvoicedQuantity@unitCode, LineExtensionAmount, Item/Name, Item/ClassifiedTaxCategory/{ID, TaxScheme/ID=VAT}, Price/PriceAmount}`; DueDate or PaymentTerms when payable >0; BuyerReference or OrderReference [L, from memory].
NL rules (fatal) [H]: NL-R-001 credit note needs `BillingReference`; R-002/004 street, city, postcode for NL supplier/customer; R-003/005 legal-entity ID schemeID 0106 or 0190; R-007 `PaymentMeans` required when payable >0; R-008 PaymentMeansCode ∈ {30, 48, 49, 57, 58, 59}; R-009 order line reference needs order reference.

| Cat | Use in Helder | Rate | Exemption reason | Extra |
|---|---|---|---|---|
| S | NL 21/9 | >0 | forbidden | seller VAT-ID |
| Z | NL domestic 0% | 0 | forbidden | |
| AE | btw verlegd; EU B2B services [M] | 0 | `VATEX-EU-AE` / "Reverse charge" | buyer VAT-ID or legal ID |
| K | Intra-EU goods | 0 | `VATEX-EU-IC` / "Intra-community supply" | buyer VAT-ID, delivery date or period, deliver-to country |
| G | Export | 0 | `VATEX-EU-G` / "Export outside the EU" | |
| E | Exempt (art. 11); KOR [L] | 0 | required (`VATEX-EU-132-1x` or text) | |
| O | Outside scope | none | `VATEX-EU-O` / "Not subject to VAT" | **no seller/buyer VAT-ID allowed; cannot mix with other categories** |

## 10. Company-level
| Topic | Value |
|---|---|
| Vpb 2026 | 19% up to €200,000; 25.8% above (unchanged) [H] |
| Retention | 7 years; 10 years for immovable property and OSS records [H] |
| XAF | XML Auditfile Financieel: open XML export of ledger, journals, lines, debtors/creditors, VAT codes for tax audits/accountants. 3.2 (2014) widely used; 4.0 adds RGS; older versions reportedly phased out 1 Jan 2027 [L]. Build 4.0 export |

| | B.V. | V.O.F. |
|---|---|---|
| Profit tax | Vpb in entity; accrue 9700/1790 | None in entity; partners pay income tax on profit share |
| Owner pay | DGA on payroll (4000); dividend with 15% withholding | No salary; privé-opnamen against partner capital, not expense |
| Equity | Share capital, reserves, undistributed result | Per partner: kapitaal + stortingen − opnamen + profit share at year end |
| BTW | Entity; no yearly filing | Firm is the taxable person with own RSIN-based btw-id; yearly filing possible |
| Annual accounts | File with KVK | No filing |
| Liability | Limited | Joint and several |

## 11. Payment terms
Default 30 days if nothing agreed; max 60 days B2B (longer only if not unfair to creditor); large company → SME/zzp max 30 days; government 30 days [H]. Statutory commercial interest **10.4% since 1 Jul 2026** (ECB refi + 8 pp; resets 1 Jan and 1 Jul); non-commercial 4% since 1 Jan 2026 [H]. Minimum collection cost €40.

## Changing around 1 Jan 2027 / not verified
- Q4-2026 return and payment due 31 Jan 2027 (Sunday); commercial interest resets 1 Jan 2027; RGS 3.9 definitive 11 Dec 2026; XAF 3.2 sunset [L]; 2027 Vpb rates not checked.
- Not confirmed on a primary source: art. 35a statute text (BD pages used instead), 5c–5g arithmetic, KVK checksum, exact ICL wording, services to non-EU customers on the return, UBL category for KOR, monthly-filing € threshold, DGA minimum salary 2026, B2G supplier obligation date.
- Make rates, rubriek mapping, deadlines and interest date-effective config rows per jurisdiction, not code.

## Key facts (researcher)
- [high] NL BTW rates in 2026 are 21% (general), 9% (reduced) and 0%; 21% applies to everything not exempt or covered by 9%/0%. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/tarieven_en_vrijstellingen/)
- [high] From 1 January 2026 accommodation (logies) is taxed at 21% instead of 9%; separately offered facilities such as breakfast stay at 9% and all-in prices must be split. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/berichten/nieuws/btw-logies)
- [high] Camping pitches (kampeergelegenheid) remain in the 9% services list; hotels/holiday lets are no longer listed there. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/tarieven_en_vrijstellingen/diensten_9_btw)
- [high] BTW return amounts must be rounded to whole euros, rounding in the taxpayer's favour is permitted, and negative amounts carry a minus sign. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Rubriek 1e (base only) holds domestic 0%-rated supplies and supplies where VAT is reverse-charged to the customer; export goes to 3a, intra-EU to 3b; exempt supplies are not reported at all. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Rubriek 2a (base + tax) is for domestic supplies where VAT is reverse-charged to you; the self-assessed VAT is deducted again in 5b. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Rubriek 3b (base only) covers intra-EU supplies of goods AND intra-EU B2B services and must be specified in the ICP; goods are reported by invoice date, services by the period performed. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Rubriek 4a (base + tax, no split by rate) covers imports under an Article 23 licence and services bought from non-EU suppliers with reverse charge; the VAT is deducted in 5b. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Rubriek 4b (base + tax) covers intra-EU acquisitions of goods and reverse-charged services from EU suppliers, except services on immovable property which go to 2a. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Rubriek 1d (private use) is filled in only in the last return of the year; rubriek 1c is used for the 13% sports-canteen forfait. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] Input VAT (5b) is deducted in the period in which the supplier invoiced it, even if the invoice is unpaid; non-deductible items include horeca food/drink and staff benefits above EUR 227 per employee per year. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [medium] Rubriek labels 5c Subtotaal, 5d Vermindering volgens de kleineondernemersregeling, 5e Schatting vorige aangifte(n), 5f Schatting deze aangifte, 5g Totaal te betalen/terug te vragen (tax-only fields). (https://help.afas.nl/help/NL/SE/Fin_Config_VatIct_Sction_Ship.htm)
- [high] Monthly and quarterly BTW returns must be received by the last day of the month following the period; yearly returns before 1 April of the next year. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/btw-aangifte-waar-moet-u-aan-denken)
- [high] BTW payment must be received within one month after the end of the period; the payment date is the date the amount is credited to the Belastingdienst account. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/btw_betalen/op_tijd_betalen)
- [high] Quarterly deadlines for 2026: Q1 30 April 2026, Q2 31 July 2026, Q3 31 October 2026, Q4 31 January 2027; yearly return 2026 due 31 March 2027. (https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/uiterste-aangifte-en-betaaldatums)
- [high] Yearly BTW filing requires: less than EUR 1,883 VAT payable per year, no Article 23 licence, a natural person or partnership of only natural persons, and at most EUR 10,000 per year for each intra-EU flow; so a B.V. cannot file yearly. (https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/wijziging-aangiftetijdvak-btw)
- [high] Errors of at most EUR 1,000 VAT may be corrected in the next BTW return; above EUR 1,000 the Suppletie btw form is mandatory. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/aangifte_corrigeren/)
- [high] Bad-debt VAT relief: a receivable counts as uncollectible at the latest 1 year after the agreed due date; reclaim by reducing both base and VAT in 1a/1b of that period. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] BTW is paid to IBAN NL04 RABO 0200 1122 44 in the name of Belastingdienst with a betalingskenmerk. (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_bij_btw_aangifte_ob0731t63fd.pdf)
- [high] ICP for goods may be filed quarterly only if intra-EU goods supplies are at most EUR 50,000 per quarter in the current and each of the previous four quarters; otherwise monthly; yearly filing needs a permit. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp)
- [high] The ICP total must equal rubriek 3b of the BTW return for the same period; no ICP is needed for a period without intra-EU supplies; errors are corrected in the next ICP. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/)
- [medium] ICP lists per customer the VAT identification number and the total amount for the period, and must be received within 1 month after the end of the period (2017 edition of the explanatory notes). (https://download.belastingdienst.nl/belastingdienst/docs/toelichting_digitale_opgaaf_intracommunautaire_pres_ob1291t71fd.pdf)
- [high] KOR: turnover not more than EUR 20,000 per calendar year; available to sole proprietors, partnerships (V.O.F.) and legal entities (B.V.); no VAT charged, no VAT returns, no input VAT recovery. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/hoe_werkt_de_btw/kleineondernemersregeling/kleineondernemersregeling)
- [high] Invoices must be sent no later than the 15th day of the month following the month of supply; a digital invoice requires the customer's acceptance. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/)
- [high] Mandatory invoice fields: full legal name and physical address of seller and buyer, seller btw-id, KVK number if registered, invoice date, sequential unique invoice number (one or more series), description and quantity, supply date, net amount per VAT rate, VAT rate, VAT amount. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/factuureisen)
- [high] A simplified invoice is allowed when the amount is at most EUR 100 including VAT or when it amends an original invoice (then it must reference the original); it is not allowed for intra-EU supplies, distance sales or cross-border reverse-charge supplies. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/factuureisen/aangepaste_regels_facturen/vereenvoudigde_factuur)
- [high] A reverse-charge invoice must state 'btw verlegd' and the customer's btw-identificatienummer, with no VAT charged. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/factuureisen/aangepaste_regels_facturen/u_maakt_gebruik_van_de_verleggingsregeling)
- [high] Invoice VAT amounts are rounded arithmetically to cents (third decimal 5 or higher rounds up), either per line or on the invoice total, but the two methods may not be mixed. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/btw-bedrag_afronden)
- [high] btw-id format is NL + 9 digits + B + 2 digits; for B.V./V.O.F. the 9 digits are the RSIN; for sole proprietors it contains no BSN. (https://ondernemersplein.overheid.nl/nummers-voor-de-btw/)
- [medium] A Dutch VAT number validates if the first 9 digits pass the 11-proef ((9*d1+...+2*d8 - d9) mod 11 = 0) OR the full string incl. NL passes ISO 7064 mod 97-10 (= 1); NL002455799B11 is a valid post-2020 example that passes only the mod-97 check. (https://raw.githubusercontent.com/arthurdejong/python-stdnum/master/stdnum/nl/btw.py)
- [high] An OIN is always 20 positions: 8-digit prefix + 9-digit main number + suffix 000 (or 8-digit main + 0000); prefix 00000001 = RSIN, 00000003 = KVK number, 00000004 = SubOIN. (https://gitdocumentatie.logius.nl/publicatie/dk/oin/2.2.2/)
- [high] Peppol BIS Billing 3.0 CustomizationID is urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0 and ProfileID is urn:fdc:peppol.eu:2017:poacc:billing:01:1.0. (https://docs.peppol.eu/poacc/billing/3.0/syntax/ubl-invoice/tree/)
- [medium] NLCIUS (also known as SI-UBL 2.0) is identified by urn:fdc:nen.nl:nlcius:v1.0, giving CustomizationID urn:cen.eu:en16931:2017#compliant#urn:fdc:nen.nl:nlcius:v1.0; an NLCIUS invoice also complies with Peppol BIS 3 and EN 16931. (https://econnect.eu/en/docs/knowledge/document-formats/formats/nlcius)
- [high] Peppol EAS scheme IDs: 0106 = Dutch KVK number, 0190 = OIN, 9944 = Netherlands VAT number; 9944 is not in the ISO 6523 ICD list used for party/legal identifiers. (https://docs.peppol.eu/poacc/billing/3.0/codelist/eas/)
- [high] Peppol NL rules (fatal): NL-R-003 Dutch supplier legal entity ID must use schemeID 0106 or 0190; NL-R-001 credit notes must contain an invoice reference; NL-R-007 PaymentMeans required when the customer pays; NL-R-008 PaymentMeansCode must be 30, 48, 49, 57, 58 or 59. (https://docs.peppol.eu/poacc/billing/3.0/bis/)
- [high] EN 16931 VAT categories: S rate >0 and exemption reason forbidden; Z rate 0 and reason forbidden; E, AE, K, G, O require an exemption reason; K additionally requires buyer VAT ID, delivery date or invoicing period and deliver-to country; O forbids seller and buyer VAT IDs and a VAT rate. (https://docs.peppol.eu/poacc/billing/3.0/bis/)
- [high] VATEX codes: VATEX-EU-AE only with category AE (reverse charge), VATEX-EU-IC only with K (intra-community supply), VATEX-EU-G only with G (export), VATEX-EU-O only with O (not subject to VAT). (https://docs.peppol.eu/poacc/billing/3.0/codelist/vatex/)
- [high] Corporate income tax 2026: 19.0% on taxable amount up to EUR 200,000 and 25.8% above; unchanged from 2025. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/winst/vennootschapsbelasting/veranderingen-vennootschapsbelasting-2026)
- [high] Invoices and administration must be kept 7 years; invoices concerning immovable property and OSS records 10 years. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/uw_facturen_bewaren)
- [high] Statutory commercial interest (wettelijke handelsrente) is 10.4% since 1 July 2026; statutory interest for non-commercial transactions is 4% since 1 January 2026. (https://www.rijksoverheid.nl/onderwerpen/schulden/vraag-en-antwoord/hoogte-wettelijke-rente)
- [high] B2B payment term is 30 days if nothing is agreed, maximum 60 days by agreement; large companies must pay SMEs and self-employed within 30 days; government within 30 days; minimum collection cost EUR 40. (https://ondernemersplein.overheid.nl/wetten-en-regels/betalingstermijn-incassokosten-en-wettelijke-rente/)
- [medium] No B2B e-invoicing mandate exists in NL in 2026; a cabinet letter of 11 September 2026 plans mandatory domestic B2B e-invoicing from 1 July 2030 and domestic digital reporting from 1 July 2031 (EN 16931, network not yet chosen, legislation not yet adopted). (https://www.grantthornton.nl/en/insights-en/tax/btw/netherlands-opts-for-broad-implementation-of-vida-through-mandatory-e-invoicing-and-digital-vat-reporting/)
- [high] RGS reference codes start with B (balance) or W (P&L) followed by 3-letter segments per level (level 4 = ledger account, level 5 = mutation); RGS 3.9 beta was published 12 October 2026 and the definitive 3.9 is planned for 11 December 2026. (https://www.referentiegrootboekschema.nl/releasekalender-rgs)
- [medium] RGS codes used in the recommended chart (e.g. 1100 Bank = BLimBanRba, 1300 Debiteuren = BVorDebHad, 1600 Crediteuren = BSchCreHac, btw = BSchBepBtw, 3030 Voorraad handelsgoederen = BVrdHanVoo, 0800 Aandelenkapitaal = BEivGokGea, V.O.F. privé-opname = BEivKapPro) come from a software vendor's RGS-mapped standard chart, not the official RGS file. (https://help.afas.nl/help/NL/SB/131695.htm)
- [high] A V.O.F. gets its own btw-id and files BTW itself, partners are taxed on their profit share via income tax, and it does not file annual accounts with KVK; a B.V. is a legal entity paying corporate income tax and withholding 15% dividend tax. (https://www.kvk.nl/starten/de-vennootschap-onder-firma-vof/)
- [low] XAF (XML Auditfile Financieel) older versions are reportedly phased out by the Belastingdienst per 1 January 2027 in favour of XAF 4.0 with RGS linkage; other sources say 4.0 applied from 1 January 2026. (https://www.accountancyvanmorgen.nl/2026/06/26/xaf-4-0-komt-eraan-maar-de-accountant-zit-nog-te-stoeien-met-excel/)

## VERIFICATION (independent fact-check, 46 claims checked)

### Corrections
- **UNVERIFIABLE** — 12. Labels 5c Subtotaal, 5d Vermindering volgens de kleineondernemersregeling, 5e Schatting vorige aangifte(n), 5f Schatting deze aangifte, 5g Totaal te betalen/terug te vragen
  - correction: Only found on a vendor page (AFAS). The official 2026 Toelichting contains no 5a/5c-5g text at all: it describes 5b and then 'Totaal te betalen of terug te vragen - het aangifteprogramma berekent automatisch'. The official suppletie notes (Jan 2025) show only '5a Verschuldigde btw (rubrieken 1 t/m 4)', '5b Voorbelasting' and a total. Hard-code 5a/5b with those official labels; treat 5c-5g as display-only legacy labels, with 5d/5e/5f always 0.
  - source: https://help.afas.nl/help/NL/SE/Fin_Config_VatIct_Sction_Ship.htm
- **CORRECTED** — 16. Yearly filing: < EUR 1,883 VAT/yr, no art. 23 licence, natural person(s) only, at most EUR 10,000 per intra-EU flow; B.V. cannot
  - correction: The intra-EU limit is strict: 'voor minder dan EUR 10.000' (< 10,000, not <= 10,000), tested separately for each of four flows: intra-EU supplies, intra-EU services supplied, intra-EU acquisitions, intra-EU services received. Rest confirmed; a V.O.F. qualifies only if all partners are natural persons.
  - source: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/wijziging-aangiftetijdvak-btw
- **CORRECTED** — 33. NLCIUS (= SI-UBL 2.0) CustomizationID urn:cen.eu:en16931:2017#compliant#urn:fdc:nen.nl:nlcius:v1.0; an NLCIUS invoice also complies with Peppol BIS 3 and EN 16931
  - correction: The identifier string is right, and NLCIUS is a CIUS of EN 16931. But a document carrying the NLCIUS CustomizationID is NOT a valid Peppol BIS 3 document: fatal rule PEPPOL-EN16931-R004 requires CustomizationID to start with urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0, and BIS adds rules NLCIUS lacks (R003 buyer/order reference, R010/R020 endpoint IDs). The Dutch rules are embedded in Peppol BIS as NL-R-001..009. The two IDs are mutually exclusive per document; pick per channel. The 'automatically complies' sentence is a vendor (eConnect) statement only. NLCIUS is now managed by the NEN e-invoicing committee (formerly STPE).
  - source: https://raw.githubusercontent.com/OpenPEPPOL/peppol-bis-invoice-3/master/rules/sch/PEPPOL-EN16931-UBL.sch
- **UNVERIFIABLE** — 46. XAF older versions reportedly phased out 1 Jan 2027 in favour of XAF 4.0 with RGS; other sources say 1 Jan 2026
  - correction: The Belastingdienst ODB pages give no phase-out date. Two secondary sources agree on 1 Jan 2027 (AFAS: 'De Belastingdienst accepteert vanaf 1 januari 2027 uitsluitend XAF 4.0 voor aanlevering', applying to the file format regardless of fiscal year; Accountancy Vanmorgen). The 1 Jan 2026 date comes from one non-authoritative blog. ODB facts: XAF 4.0 evolved from 3.2 (2014), consultation Oct 2024; current validation spec is for XAF 4.03 (revised 22 Oct 2026: one RGS code may link to several GL accounts). Build 4.0x only.
  - source: https://odb.belastingdienst.nl/auditfiles/achtergrond-informatie-xaf4-0/

### Confirmed
- 1. NL BTW rates 2026 are 21% / 9% / 0%; 21% is the residual rate
- 2. Logies 9% -> 21% from 1 Jan 2026; separately offered facilities stay 9%; all-in prices must be split
- 3. Camping pitches remain in the 9% services list; hotels/holiday lets no longer listed
- 4. Return amounts in whole euros, rounding in taxpayer's favour allowed, negatives with minus sign
- 5. Rubriek 1e = domestic 0% supplies + supplies with VAT reverse-charged to customer; export 3a, intra-EU 3b; exempt not reported
- 6. Rubriek 2a (base + tax) = supplies where VAT is reverse-charged to you; deducted again in 5b
- 7. Rubriek 3b = intra-EU goods AND intra-EU B2B services, specified in ICP; goods by invoice date, services by performance period
- 8. Rubriek 4a (base + tax, no rate split) = art. 23 imports + reverse-charged services from non-EU suppliers; deducted in 5b
- 9. Rubriek 4b (base + tax) = intra-EU acquisitions of goods + reverse-charged EU services, except immovable-property services -> 2a
- 10. Rubriek 1d only in last return of the year; 1c = 13% sports-canteen forfait
- 11. 5b input VAT deducted in the period it was invoiced even if unpaid; non-deductible: horeca food/drink, staff benefits > EUR 227 p.p./yr
- 13. Monthly/quarterly returns due last day of the month following the period; yearly before 1 April
- 14. Payment must be received within one month after period end; payment date = date credited to Belastingdienst account
- 15. 2026 quarterly deadlines 30 Apr, 31 Jul, 31 Oct 2026, 31 Jan 2027; yearly 2026 due 31 Mar 2027
- 17. Errors <= EUR 1,000 VAT corrected in next return; above EUR 1,000 Suppletie btw mandatory
- 18. Bad debt: uncollectible at latest 1 year after agreed due date; reduce base and VAT in 1a/1b
- 19. BTW paid to IBAN NL04 RABO 0200 1122 44, name Belastingdienst, with betalingskenmerk
- 20. ICP goods quarterly only if <= EUR 50,000 per quarter in current and each of previous 4 quarters; else monthly; yearly needs permit
- 21. ICP total must equal 3b for the same period; no ICP when nothing supplied; errors corrected in next ICP
- 22. ICP lists per customer VAT-ID + period total; must be received within 1 month after period end (2017 notes)
- 23. KOR: turnover <= EUR 20,000 per calendar year; sole proprietors, partnerships, legal entities; no VAT charged, no returns, no deduction
- 24. Invoice must be sent by the 15th day of the month following the month of supply; digital invoice requires customer's acceptance
- 25. Mandatory invoice fields list
- 26. Simplified invoice: <= EUR 100 incl. VAT or amendment of original (must reference it); not for ICL, distance sales, cross-border reverse charge
- 27. Reverse-charge invoice must state 'btw verlegd' and customer's btw-id, no VAT charged
- 28. Invoice VAT rounded arithmetically to cents, per item or on total, methods may not be mixed
- 29. btw-id = NL + 9 digits + B + 2 digits; RSIN for B.V./V.O.F.; no BSN for sole proprietors
- 30. Dutch VAT number valid if 9 digits pass 11-proef OR full string incl. NL passes ISO 7064 mod 97-10 (=1); NL002455799B11 passes only mod-97
- 31. OIN always 20 positions: 8 prefix + 9 main + 000 (or 8 main + 0000); 00000001 RSIN, 00000003 KVK, 00000004 SubOIN
- 32. Peppol BIS Billing 3.0 CustomizationID and ProfileID strings
- 34. EAS: 0106 = KVK, 0190 = OIN, 9944 = Netherlands VAT number; 9944 not in ICD list
- 35. NL-R-003, NL-R-001, NL-R-007, NL-R-008 (fatal)
- 36. EN 16931 VAT category rules for S, Z, E, AE, K, G, O
- 37. VATEX-EU-AE only with AE, -IC only with K, -G only with G, -O only with O
- 38. Vpb 2026: 19.0% up to EUR 200,000, 25.8% above; unchanged
- 39. Retention 7 years; 10 years for immovable property invoices and OSS records
- 40. Statutory commercial interest 10.4% since 1 Jul 2026; non-commercial 4% since 1 Jan 2026
- 41. B2B term 30 days default, max 60 by agreement; large company -> SME/self-employed 30 days; government 30 days; min collection cost EUR 40
- 42. No B2B e-invoicing mandate in 2026; cabinet letter 11 Sep 2026 plans domestic B2B e-invoicing 1 Jul 2030 and domestic digital reporting 1 Jul 2031
- 43. RGS codes B/W + 3-letter segments per level (4 = ledger account, 5 = mutation); 3.9 beta published 12 Oct 2026; definitive 11 Dec 2026
- 44. RGS codes in the recommended chart come from a vendor's RGS-mapped chart, not the official RGS file
- 45. V.O.F. has own btw-id, partners pay income tax, no annual accounts at KVK; B.V. pays Vpb and withholds 15% dividend tax

### Additional gaps an implementer must handle
- SPEC DEFECT, UBL credit note: the spec says 'InvoiceTypeCode (380; credit 381)'. In Peppol BIS the Invoice root rejects 381 (fatal PEPPOL-EN16931-P0100; allowed set includes 380, 384, 389, not 381). A credit note is a separate UBL CreditNote document: root CreditNote, cbc:CreditNoteTypeCode 381 (P0101 allows 381, 396, 81, 83, 532), cac:CreditNoteLine, cbc:CreditedQuantity@unitCode, no header DueDate (use PaymentMeans/PaymentDueDate), and BillingReference/InvoiceDocumentReference/ID (NL-R-001).
- CustomizationID must be an export-profile parameter: Peppol network = Peppol BIS id (R004 fatal otherwise); NLCIUS id only for SI-UBL 2.0/NLCIUS exchanges. Do not emit one file and label it both.
- Peppol fatal rules missing from the spec's minimal list: R003 (BuyerReference or OrderReference/ID), R010/R020 (EndpointID with schemeID for buyer and seller, so the customer's Peppol ID must be stored), BR-CO-25 (DueDate or PaymentTerms when payable > 0), BR-CO-09 (VAT ID with country prefix; Greece is EL), BR-x-02 (seller VAT ID for S/Z/E/AE/K/G), BR-DEC (max 2 decimals), R120 (line net = qty x price/base qty + charges - allowances). From memory, not re-read: BR-61 requires PayeeFinancialAccount/ID (IBAN) when PaymentMeansCode is 30 or 58.
- NL-R scoping for the data model: addresses need separate StreetName, CityName, PostalZone (NL-R-002/004); PartyLegalEntity/CompanyID may only carry a KVK (0106) or OIN (0190) with non-empty value, never the VAT number; for non-NL customers omit CompanyID or use the correct ICD; NL-R-008 code list applies only NL-to-NL.
- VAT category traps: category O (e.g. services to non-EU business, place of supply abroad) forbids seller, tax-rep and buyer VAT IDs and a rate, and cannot be mixed with other categories, so the exporter must strip PartyTaxScheme[VAT] and refuse mixed invoices. KOR sellers: no NL VATEX code exists; use E with free-text reason (official NL guidance not found); E still requires a seller VAT/tax identifier.
- Use the 'round VAT on the total per rate' method: EN 16931 computes VAT per category (BT-117 = BT-116 x rate/100, BIS section 10.4 and BR-CO-17) and the Belastingdienst allows it, but forbids mixing with per-line rounding. Per-line rounding risks TaxSubtotal mismatches.
- Return rounding order: round each rubriek first (owed tax toward minus infinity, 5b toward plus infinity so negatives stay favourable), then 5a = sum of rounded taxes and total = 5a - 5b. In the digital return 5a is an automatic sum of rubrieken 1-4 and the total is computed by the program; never sum unrounded and round once.
- Tax-point date needed per line, separate from posting date: 3b goods by invoice date; 3b services and 4b services by period of performance (invoice date irrelevant); bad-debt relief by the period the 1-year term expires. A posting-date-only engine misallocates periods.
- 3b = ICP equality check needs exceptions: ICL of new means of transport to non-VAT-registered buyers is in 3b but not ICP; excluded services (exempt/0% in customer country, OSS, immovable property, passenger transport, event admission, catering, short-term vehicle hire) are in neither; ICP period may differ from the BTW period. OSS turnover is never in the NL return.
- Country mapping must be (country, goods/services): Northern Ireland is EU for goods (3b/4b/ICP, prefix XI) and non-EU for services; UK otherwise third country (Toelichting 2026).
- Services to non-EU business customers: no rubriek exists (3a is goods only per the Toelichting); secondary source SRA says nothing is reported. Keep it out of the return rather than 'configurable into 3a'.
- Buyer-side bad debt mirror (secondary source SRA, Aug 2026): input VAT deducted on a purchase invoice still unpaid 1 year after its due date must be repaid by reducing 5b (5b can go negative); re-deduct when paid later. Add an 'AP > 1 year overdue' check.
- Suppletie semantics: the form restates the full corrected figures for the period plus 'Totaalbedrag eerdere btw-aangifte over dit tijdvak' (not deltas); period must start on the 1st and end on the last day of a month; a 3b correction also needs a letter to Belastingdienst/Central Liaison Office, Postbus 378, 7600 AJ Almelo; a wrong suppletie is fixed by objection, not a second suppletie.
- KOR flag must not fully disable the return: per government/secondary sources a KOR participant still files an incidental return for VAT reverse-charged to them (EU services, intra-EU acquisitions; goods from EU once >= EUR 10,000/yr). Voluntary exit only from the first day of a return period with at least 4 weeks notice. KOR invoice text and 'no btw-id needed' come from secondary sources only.
- Filing frequency is set by the Belastingdienst (monthly can be imposed after late filing/payment); the often-quoted EUR 15,000 per quarter rule is not on the official page. Store frequency as a company setting, never derive it.
- New in 2026: 5-year revision period for investment services on immovable property >= EUR 30,000 excl. VAT (year of first use + 4); if taxable use shifts by more than 10%, report extra VAT in rubriek 1 or extra deduction in 5b of the last return of the year. General deduction revision goes to rubriek 1 (too much deducted) or 5b (too little).
- Betalingskenmerk: comes from the aangiftebrief / Mijn Belastingdienst per period; payment without it cannot be processed. Let the user enter it; the generation algorithm was not verified here. iDEAL|Wero payment is limited to EUR 50,000 and to returns filed in Mijn Belastingdienst Zakelijk.
- Identifier validation limits: the btw-id checksum cannot tell a legacy BSN-based sole-proprietor number (passes 11-proef, invalid as btw-id since 2020) from a valid RSIN-based one; only VIES confirms. Validate OIN as 20 characters with known prefix, not as 20 digits.
- RGS: validate every code in the chart against the official RGS Excel before shipping (only seven were spot-checked, against a vendor chart). XAF 4.03 exports the RGS code per ledger account and allows one RGS code on several accounts, so 1500/1510/1520/1530/1590 sharing BSchBepBtw is acceptable there.
- Belastingplan 2027 (secondary sources, not yet law): no BTW rate change per 1 Jan 2027; balloon rides 9% to 21% from 1 Jan 2028; sierteelt decision moved to Belastingplan 2028.
- NOT VERIFIED on a primary source in this pass: private-use car forfait (2.7% / 1.5% of list price), VAT amount in EUR on foreign-currency invoices (Art. 230 VAT Directive, relevant for multi-currency and UBL TaxCurrencyCode), tax point for intra-EU acquisitions (invoice date vs 15th of following month), exact ICL invoice wording, current Intrastat thresholds, B2G obligation dates, NPa policy on 9944 endpoints, 'RGS 3.8 is current definitive'. Treat these as open before hard-coding.