# Voorbeeldbestanden / Sample files

Gemaakt voor het demobedrijf van **2026-11-17** / generated for the demo company as of **2026-11-17**.

## Nederlands

Sleep een bestand naar de Inbox van Helder (bankafschriften: scherm Bank) en kijk wat er gebeurt. Alles is verzonnen.
De bestanden horen bij het demobedrijf van de datum hierboven: op een andere dag heeft het demobedrijf andere
factuurnummers en bedragen, en passen vooral de bankafschriften niet meer. Maak ze dan opnieuw:
`npx tsx src/server/seed/samples.ts`.

- `1-factuur-verpakkingshuis.pdf` - Nette Nederlandse factuur met 9% en 21% btw van een bekende leverancier, op voorraadartikelen. Voorstel: inkoopfactuur, zeker (Verpakkingshuis De Vouw B.V.)
- `2-factuur-nieuwe-leverancier.pdf` - Factuur van een leverancier die Helder nog niet kent: bij goedkeuren wordt de leverancier aangemaakt. Voorstel: inkoopfactuur, controleer (nieuwe leverancier)
- `3-factuur-telfout.pdf` - Factuur waarvan een regel niet klopt (38 x 9,40 is geen 375,20): Helder wijst de fout aan. Voorstel: inkoopfactuur, onzeker (Pakketdienst Snelweg B.V.)
- `4-creditnota-lindhout.pdf` - Creditfactuur van een bekende leverancier: wordt een inkoopfactuur met negatieve bedragen. Voorstel: inkoopfactuur, controleer (Baristagroothandel Lindhout B.V.)
- `5-invoice-usd.pdf` - Engelstalige factuur in dollars: omgerekend tegen de koers van de factuurdatum, met de vraag om de btw bij invoer na te kijken. Voorstel: inkoopfactuur, controleer (Cooperativa Cafetera Alto Mirador)
- `6-bestelling-espressobar.eml` - Bestelling per e-mail in gewone taal: wordt een conceptfactuur met jouw producten en prijzen. Voorstel: verkoopfactuur (concept), controleer (Espressobar Zwarte Kat)
- `7-e-factuur-lindhout.xml` - E-factuur (UBL 2.1): de velden worden exact overgenomen, er wordt niets geraden. Voorstel: inkoopfactuur, zeker (Baristagroothandel Lindhout B.V.)
- `8-bankafschrift-camt053.xml` - Bankafschrift (CAMT.053) met 8 regels: klanten die openstaande facturen betalen, een betaalde inkoopfactuur en twee maandelijkse incasso's. Importeer op het scherm Bank; Helder stelt daarna per regel een match voor.
- `9-bankafschrift-ing.csv` - Bankafschrift (ING CSV) met 6 regels van dezelfde soort; de regels zijn andere dan in het CAMT-bestand. Importeer op het scherm Bank; Helder stelt daarna per regel een match voor.

## English

Drop a file into Helder's Inbox (bank statements: the Bank screen) and see what happens. Everything is fictional.
The files belong to the demo company of the date above: on another day the demo company has other invoice numbers
and amounts, and the bank statements in particular no longer fit. Generate them again:
`npx tsx src/server/seed/samples.ts`.

- `1-factuur-verpakkingshuis.pdf` - Clean Dutch bill with 9% and 21% VAT from a known supplier, on stock items. Proposal: bill, sure (Verpakkingshuis De Vouw B.V.)
- `2-factuur-nieuwe-leverancier.pdf` - Bill from a supplier Helder does not know yet: approving it creates the supplier. Proposal: bill, check (new supplier)
- `3-factuur-telfout.pdf` - Bill with a line that does not add up (38 x 9.40 is not 375.20): Helder points at the error. Proposal: bill, unsure (Pakketdienst Snelweg B.V.)
- `4-creditnota-lindhout.pdf` - Credit note from a known supplier: becomes a bill with negative amounts. Proposal: bill, check (Baristagroothandel Lindhout B.V.)
- `5-invoice-usd.pdf` - English-language invoice in US dollars: converted at the rate of the invoice date, with a note to check the import VAT. Proposal: bill, check (Cooperativa Cafetera Alto Mirador)
- `6-bestelling-espressobar.eml` - Order by e-mail in everyday Dutch: becomes a draft invoice with your products and prices. Proposal: sales invoice (draft), check (Espressobar Zwarte Kat)
- `7-e-factuur-lindhout.xml` - E-invoice (UBL 2.1): the fields are taken over exactly, nothing is guessed. Proposal: bill, sure (Baristagroothandel Lindhout B.V.)
- `8-bankafschrift-camt053.xml` - Bank statement (CAMT.053) with 8 lines: customers paying open invoices, a bill we paid and two monthly direct debits. Import on the Bank screen; Helder then suggests a match for each line.
- `9-bankafschrift-ing.csv` - Bank statement (ING CSV) with 6 lines of the same kind; the lines differ from those in the CAMT file. Import on the Bank screen; Helder then suggests a match for each line.
