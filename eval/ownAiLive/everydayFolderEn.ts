/**
 * Hand-written English logistics Documents for the `everyday` 12-Document Folder (#4392).
 * Each Document covers its own operational topic for Meridian Logistics (FY 2026), carries
 * realistic surrounding figures alongside its scored fact, and shares no boilerplate across files.
 */
import type { EverydayFolderDocContent } from "./everydayFolderTypes";

export const EVERYDAY_FOLDER_EN: Readonly<Record<string, EverydayFolderDocContent>> = {
  "01-Freight-Overview.md": {
    kind: "markdown",
    markdown: `# Meridian Corridor Freight Overview — FY 2026

Prepared by Commercial Operations, 14 November 2026. Scope covers coastal linehaul, regional less-than-truckload distribution, and dedicated contract carriage across Meridian Logistics' six regional depots (North Port, West Bay, East Freight Yard, South Ridge, Estuary Store, and Midtown Hub).

## Commercial Summary and Billing Mix

Total corridor volume rose 6.4% year over year to 1,418,200 billed consignments, supported by resilient grocery and consumer-goods replenishment alongside an 11.2% rebound in industrial spare parts moving out of East Freight Yard. Regional freight billings for the Meridian corridor closed at $62.45 million across all contract tiers, outpacing the $59.80 million budget set in January by $2.65 million. Dedicated multi-year shipper contracts contributed $38.90 million (62.3% of total billings), scheduled less-than-truckload lanes accounted for $16.15 million (25.9%), and spot brokerage movements generated the remaining $7.40 million (11.8%).

Average revenue per consignment improved from $42.80 in FY 2025 to $44.03 in FY 2026 as average pallet density climbed from 1.62 to 1.74 tonnes per drop. Fuel-surcharge pass-through remained formula-linked to the weekly coastal diesel index, averaging 13.8% of base linehaul charges across the twelve-month period and absorbing second-quarter crude volatility without eroding gross margin.

## Lane Performance by Origin Hub

| Origin Depot | Consignments | Billed Revenue ($M) | On-Time Delivery | Average Load Factor | Avg. Drop Weight (t) |
| --- | ---: | ---: | ---: | ---: | ---: |
| North Port | 342,600 | 15.80 | 96.1% | 84.5% | 1.88 |
| West Bay | 218,400 | 11.25 | 95.4% | 81.2% | 1.54 |
| East Freight Yard | 289,100 | 12.60 | 94.8% | 86.0% | 1.96 |
| South Ridge | 196,500 | 8.40 | 96.7% | 79.8% | 1.68 |
| Estuary Store | 164,800 | 6.55 | 95.9% | 82.4% | 1.71 |
| Midtown Hub | 206,800 | 7.85 | 94.2% | 83.1% | 1.61 |

North Port remained the largest revenue contributor after onboarding two consumer-electronics distributors in April that added 41,200 annualised pallet drops. Midtown Hub experienced tighter dock turnaround in August during arterial bridge resurfacing, trimming its on-time score by 1.3 percentage points before schedule buffers and staggered 04:30 wave departures restored punctuality in October.

## Vertical Sector Mix and Account Concentration

Retail and fast-moving consumer goods generated 37.4% of total billings ($23.36 million), followed by industrial machinery and components at 24.8% ($15.49 million), healthcare and chilled life sciences at 18.6% ($11.62 million), building materials at 11.1% ($6.93 million), and agricultural produce at 8.1% ($5.05 million). Healthcare revenue grew 14.3% year over year following cold-dock capacity additions at West Bay.

No individual shipper represents more than 8.6% of total corridor billings, keeping single-account concentration well inside the 12.0% board threshold. Top-ten accounts together represent 46.2% of revenue, down from 49.5% in FY 2025 as mid-market commercial wins broadened the billing base across 284 active corporate accounts.

## Capacity, Seasonality, and Q1 2027 Outlook

Peak autumn dispatch ran from 18 September through 30 October, with daily departures peaking at 612 linehaul runs compared with an annual weekday mean of 496 runs. Empty backhaul mileage fell from 14.6% to 12.1% following joint load-matching agreements with coastal agricultural shippers moving produce northbound out of Estuary Store and recycled packaging southbound from South Ridge.

Account renewals scheduled for Q1 2027 represent $14.30 million in annualised revenue across nine enterprise shippers. Commercial teams are targeting a 3.5% base rate adjustment to offset port gate charges and driver wage step-ups taking effect on 1 February 2027. Pipeline opportunities in port-to-warehouse drayage total $5.40 million in weighted annual value, with three regional bids awaiting final procurement sign-off in December.

## Quarterly Billing Progression and Accessorial Recovery

Quarterly billings tracked normal coastal seasonality: $14.10 million in Q1, $15.35 million in Q2, $16.40 million in Q3, and $16.60 million in Q4. Automated detention and redelivery billing launched in May lifted accessorial recovery from $1.18 million to $1.64 million while cutting customer billing disputes by 29% through timestamped geofence arrival logs attached to every invoice.
`,
  },

  "02-Cold-Chain-Audit.pdf": {
    kind: "pdf",
    pages: [
      {
        title: "Meridian Logistics — Annual Cold-Chain Quality Audit (FY 2026) — Page 1",
        paragraphs: [
          "Audit Reference: QA-CC-2026-11. Conducted between 4 October and 29 October 2026 by Meridian Quality Assurance alongside third-party validator Verifrost Calibration Services. The review covered 148 temperature-controlled reefer trailers, six chilled cross-dock chambers, and 41,620 monitored pharmaceutical and biologic consignments shipped across the coastal and inland network.",
          "Continuous cellular telemetry loggers sampled cargo compartment temperatures every five minutes, yielding 18.4 million verified time-series readings over the twelve-month audit window. Every active unit passed annual NIST-traceable three-point probe calibration (-20 C, 5 C, and 25 C) within +/-0.2 C tolerance prior to peak summer deployment in June.",
          "Chilled pharmaceutical lanes operate under a strict 2.0 C to 8.0 C envelope, while frozen clinical reagents travel at -20.0 C +/- 2.5 C and ambient-controlled diagnostic kits hold 15.0 C to 25.0 C. West Bay Cold Hub handles 46% of all healthcare volume through twelve sealed dock levellers equipped with rapid-roll air curtains that restrict ambient infiltration during 14-minute loading turns.",
          "Pre-cooling verification logs showed 99.3% adherence to the mandatory 45-minute trailer soak before pallet staging. Sixteen drivers completed remedial reefer-controller refreshers after Q2 checks flagged manual setpoint overrides during multi-drop urban rounds. Thermal mapping of all six chilled ante-rooms confirmed uniform air circulation within 0.9 C between top-rack and floor-level sensors.",
        ],
      },
      {
        title: "Meridian Logistics — Annual Cold-Chain Quality Audit (FY 2026) — Page 2",
        paragraphs: [
          "Thermal Excursion Analysis and Compliance Results: Independent sensor audits confirmed 98.42% thermal compliance across chilled pharmaceutical consignments. Frozen biologics achieved 99.15% compliance across 6,840 runs, while ambient-controlled diagnostics (15.0 C to 25.0 C) recorded 97.90% compliance across 9,110 runs.",
          "Of the 658 chilled consignments that logged a threshold excursion above 8.0 C or below 2.0 C, 514 resolved within 18 minutes during dock door openings and stayed inside validated stability budgets after pharmacist review. Only 29 shipments required quarantine holds, and 11 cartons were scrapped under manufacturer disposition orders, representing $18,640 in total product write-offs.",
          "Root-cause breakdown of the 29 quarantine events traced 12 cases to prolonged coastal ferry queues during July heatwaves, 8 cases to evaporator defrost-cycle timing clashes on older multi-temp trailers, 6 cases to improperly conditioned phase-change gel packs supplied by third-party shippers, and 3 cases to late plug-in handoffs at intermediate staging bays.",
          "Battery-backed cellular gateways cut telemetry blind spots from 1.9% in FY 2025 to 0.4% in FY 2026. Dual-probe redundancy (return-air plus mid-deck payload sensor) is now installed in 132 of the 148 reefer trailers, with the remaining 16 older boxes scheduled for retrofit during January preventative maintenance.",
        ],
      },
      {
        title: "Meridian Logistics — Annual Cold-Chain Quality Audit (FY 2026) — Page 3",
        paragraphs: [
          "Equipment Preventative Maintenance and Refrigerant Compliance: Diesel transport refrigeration units logged 312,000 combined operating hours with mean time between unscheduled compressor faults improving from 1,820 hours to 2,490 hours. Leak-detection sweeps across all six cold-storage condenser plants found zero F-gas leak rates above the 2.0% annual statutory ceiling.",
          "Backup power testing at West Bay Cold Hub and North Port verified automatic transfer switchover to twin 500 kVA standby generators within 11 seconds of simulated grid loss. Insulated dock-door foam seals are replaced on an 18-month cycle, and infrared thermography flagged four worn dock cushions at South Ridge for early replacement.",
          "Corrective Actions and Q1 2027 Audit Schedule: Quality Assurance issued three minor non-conformities covering door-seal gasket wear on those four South Ridge bays, overdue alarm-escalation drills on the weekend night shift, and inconsistent dry-ice tare weights on express parcels. All three actions carry verified closure dates prior to 28 February 2027.",
          "Two pharmaceutical shippers requested unannounced winter lane qualifications between West Bay and Valley Terminal in January 2027. Engineering has reserved six calibrated mock-payload pallets fitted with twelve-point probe arrays to validate sub-zero heating stability prior to contract expansion.",
        ],
      },
    ],
  },

  "03-Fleet-Electrification-Plan.docx": {
    kind: "docx",
    header: "Meridian Fleet Strategy — FY 2026",
    blocks: [
      { text: "Meridian Regional Fleet Electrification Plan (2026–2028)", heading: 1 },
      {
        text: "Prepared by Fleet Engineering and Asset Procurement, 6 November 2026. Meridian Logistics operates 1,180 light and medium urban delivery vans alongside 420 heavy linehaul tractors across its six regional depots. This rollout plan governs replacement of Euro-6 diesel parcel and pallet vans serving routes under 165 kilometres per shift, where predictable depot return windows allow overnight charging.",
      },
      { text: "Rollout Schedule and Vehicle Specification", heading: 2 },
      {
        text: "Phase 1 placed 112 electric 4.2-tonne high-roof vans into Midtown Hub and North Port during FY 2025, accumulating 2.94 million zero-tailpipe kilometres with 97.1% mechanical availability. Depot procurement schedules commit to deploying 347 battery-electric delivery vans by the end of the rollout, adding 118 units in FY 2027 across East Freight Yard and West Bay, and 117 units in FY 2028 across South Ridge and Estuary Store.",
      },
      {
        text: "Selected vehicles carry 118 kWh lithium-iron-phosphate packs rated for 240 kilometres of loaded winter range and 295 kilometres in mild weather. Regenerative braking on stop-start urban loops cut brake-pad replacements by 58% during the first fourteen months of service. Payload capacity stands at 1,310 kilograms after 750-kilogram cantilever tail-lift fitment, matching diesel equivalents on 91% of scheduled city routes.",
      },
      {
        text: "Battery warranties guarantee at least 80% state-of-health through 8 years or 320,000 kilometres. Real-world telematics from the Phase 1 cohort measured 0.44 kWh per kilometre in autumn city traffic and 0.56 kWh per kilometre during January morning frosts with cabin heat-pump pre-conditioning engaged while plugged in.",
      },
      { text: "Charging Infrastructure and Utility Upgrades", heading: 2 },
      {
        text: "Overnight AC charging uses 22 kW dual-port pedestals managed by dynamic load balancing so depot peak demand stays below existing transformer ceilings. Fifty-four dual-port pedestals are already energized at Midtown Hub and North Port, with 96 additional pedestals budgeted across East Freight Yard, West Bay, and South Ridge at $14,800 per installed bay including switchgear and concrete bollards.",
      },
      {
        text: "Utility interconnection studies for East Freight Yard confirmed a 1.6 MVA service upgrade will complete by 15 May 2027, avoiding temporary mobile diesel generators. Smart scheduling shifts 82% of charging energy into the 23:00–05:00 off-peak tariff band, lowering average depot electricity cost to $0.114 per kWh. Four 120 kW DC fast-charge bays at Midtown Hub support midday top-ups for double-shifted express courier vans.",
      },
      { text: "Workshop Readiness and Driver Transition", heading: 2 },
      {
        text: "High-voltage diagnostic bays with insulated floor matting, rescue hooks, and thermal-runaway quarantine parking pads have been commissioned at North Port and Midtown Hub. Scheduled servicing intervals stretch from 20,000 kilometres on diesel vans to 35,000 kilometres on electric models, removing engine-oil, particulate-filter, and urea-injector work orders entirely.",
      },
      {
        text: "Route-dispatch software now factors live cabin-heating draw, elevation grade along South Ridge arterial roads, and midday parcel weight when assigning vans to 06:00 departure waves. Drivers consistently report quieter urban deliveries during early-morning grocery drops before 07:00, helping Meridian secure extended quiet-zone municipal access permits in two downtown retail districts.",
      },
      { text: "Capital Budget and Operating Economics", heading: 2 },
      {
        text: "Total three-year capital expenditure for vehicles, chargers, and civil trenching is budgeted at $27.85 million before regional clean-fleet grants of $4.60 million. Per-kilometre energy and maintenance costs averaged $0.29 on electric vans versus $0.51 on comparable diesel vans, delivering a projected simple payback of 4.6 years at current fuel prices and cutting annual fleet diesel burn by 1.48 million litres once fully deployed.",
      },
      {
        text: "Residual-value assumptions remain conservative at 18% after eight years of urban duty, with second-life stationary battery reuse evaluated alongside Meridian's depot energy storage programme. Quarterly steering reviews track charger uptime (98.9% year to date) and spare-part lead times for onboard inverters and heat-pump compressors.",
      },
    ],
  },

  "04-Port-Tariff-Schedule.xlsx": {
    kind: "xlsx",
    sheets: [
      {
        name: "Gate_Handling_Tariffs",
        rows: [
          [
            "Tariff Code",
            "Terminal / Gate",
            "Equipment & Service",
            "Rate (USD)",
            "Billing Unit",
            "Effective Window",
            "Operational Notes",
          ],
          [
            "MQ-DRY-20",
            "Meridian Quay — North Gate",
            "20 ft dry container lift & gate pass",
            142.5,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Daylight shift 06:00–18:00; appointment required",
          ],
          [
            "MQ-DRY-40",
            "Meridian Quay — North Gate",
            "40 ft high-cube container lift & gate pass",
            178.0,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Includes chassis twist-lock inspection at exit lane",
          ],
          [
            "MQ-DRY-45",
            "Meridian Quay — North Gate",
            "45 ft pallet-wide container lift & gate pass",
            194.5,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Limited to lanes 4 through 9 with wide spreader clearance",
          ],
          [
            "MQ-OPEN-40",
            "Meridian Quay — East Gate",
            "40 ft open-top out-of-gauge handling",
            236.4,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Requires 24-hour advance crane-frame booking",
          ],
          [
            "MQ-FLAT-40",
            "Meridian Quay — East Gate",
            "40 ft flat-rack heavy machinery lift",
            262.0,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Applies up to 34 tonnes gross; escort above 34 tonnes",
          ],
          [
            "MQ-TANK-20",
            "Meridian Quay — Hazmat Apron",
            "20 ft ISO tank container certified lift",
            218.0,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Includes valve-seal verification and spill-tray spotting",
          ],
          [
            "MQ-LCL-01",
            "Meridian Quay — CFS Shed 3",
            "Consolidated LCL pallet devanning",
            28.6,
            "per pallet",
            "01 Jan 2026 – 31 Dec 2026",
            "Minimum 6 pallets per house bill of lading",
          ],
          [
            "MQ-NGT-02",
            "Meridian Quay — All Gates",
            "Off-peak night gate differential (22:00–05:00)",
            -18.5,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Congestion credit applied on pre-advised drayage moves",
          ],
          [
            "WB-BRK-01",
            "West Basin Berth 4",
            "Breakbulk steel coil quay transfer",
            19.4,
            "per tonne",
            "01 Jan 2026 – 31 Dec 2026",
            "Slings supplied by stevedore; tally sheet signed at hook",
          ],
          [
            "WB-TIM-02",
            "West Basin Berth 5",
            "Bundled kiln-dried timber quay tally & load",
            16.8,
            "per cubic m",
            "01 Jan 2026 – 31 Dec 2026",
            "Requires tarpaulin weather wrap during coastal rain alerts",
          ],
          [
            "WB-HAZ-03",
            "West Basin Berth 2",
            "IMDG Class 3/8 segregated gate escort",
            94.0,
            "per move",
            "01 Jan 2026 – 31 Dec 2026",
            "Mandatory fire-watch verification and placard check",
          ],
          [
            "EQ-WEIGH",
            "East Quay Scale House",
            "SOLAS verified gross mass (VGM) weighing",
            31.25,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Electronic certificate transmitted to carrier EDI",
          ],
          [
            "SP-RAIL-01",
            "South Spur Intermodal Apron",
            "Direct ship-to-rail transfer lift",
            116.8,
            "per container",
            "01 Jan 2026 – 31 Dec 2026",
            "Excludes inland rail linehaul tariff",
          ],
        ],
      },
      {
        name: "Reefer_and_Storage",
        rows: [
          [
            "Tariff Code",
            "Quay / Facility",
            "Service Description",
            "Approved Rate (USD)",
            "Unit",
            "Contract Reference & Terms",
          ],
          [
            "MQ-RFR-GATE",
            "Meridian Quay",
            "Special reefer gate handling & pre-trip plug-in",
            284.75,
            "USD/container",
            "The Meridian Quay special reefer gate tariff is set at $284.75 per handled container.",
          ],
          [
            "MQ-RFR-PWR",
            "Meridian Quay — Reefer Stack B",
            "Daily shore-power monitoring & probe check",
            46.5,
            "USD/day",
            "First 48 hours included; billed per 24-hour block thereafter",
          ],
          [
            "MQ-RFR-PTI",
            "Meridian Quay — Reefer Workshop",
            "Full pre-trip inspection & compressor diagnostic",
            112.0,
            "USD/unit",
            "Includes refrigerant pressure log and calibration sticker",
          ],
          [
            "MQ-RFR-GEN",
            "Meridian Quay — Chassis Pool",
            "Clip-on diesel genset rental for inland reefer haul",
            88.0,
            "USD/day",
            "Returned full of ultra-low-sulfur diesel; refueling billed at cost",
          ],
          [
            "MQ-DEM-D1",
            "Meridian Quay — Dry Yard",
            "Import demurrage days 5 to 9 after discharge",
            68.0,
            "USD/day",
            "4 calendar free days granted on standard dry imports",
          ],
          [
            "MQ-DEM-D2",
            "Meridian Quay — Dry Yard",
            "Import demurrage day 10 and beyond",
            124.0,
            "USD/day",
            "Escalated rate to keep container stack density below 78%",
          ],
          [
            "MQ-EXP-STO",
            "Meridian Quay — Export Stack",
            "Early export drop-off storage (> 5 days before ETA)",
            39.0,
            "USD/day",
            "Requires terminal operations approval during autumn peak",
          ],
          [
            "MQ-DET-01",
            "Meridian Quay — Chassis Pool",
            "Tri-axle chassis detention past 72 hours",
            52.5,
            "USD/day",
            "Waived during declared port weather closures",
          ],
          [
            "MQ-EXAM-01",
            "Meridian Quay — Inspection Bay",
            "Customs tail-gate physical exam drayage",
            165.0,
            "USD/exam",
            "Covers yard pull, bay spotting, and resealing",
          ],
          [
            "MQ-WASH-01",
            "Meridian Quay — Depot Wash",
            "Food-grade interior steam sanitization",
            74.0,
            "USD/container",
            "Dryness certificate issued prior to foodstuff loading",
          ],
          [
            "MQ-ADMIN-09",
            "Port Tariff Desk",
            "Late manifest amendment fee (< 12 h before cut-off)",
            45.0,
            "USD/filing",
            "Reviewed quarterly by Meridian Port Authority",
          ],
        ],
      },
      {
        name: "Volume_Discounts_and_Rules",
        rows: [
          [
            "Tier Band",
            "Annual Lift Volume (TEU)",
            "Dry Gate Rebate",
            "Reefer Plug Discount",
            "Free Storage Extension",
            "Settlement Cadence",
          ],
          [
            "Standard",
            "Up to 15,000 TEU",
            "0.0%",
            "0.0%",
            "None (4 free days)",
            "Net 30 monthly invoice",
          ],
          [
            "Preferred",
            "15,001 to 35,000 TEU",
            "3.5%",
            "2.0%",
            "+1 free day on dry boxes",
            "Quarterly credit note",
          ],
          [
            "Anchor Carrier",
            "35,001 to 60,000 TEU",
            "6.0%",
            "4.0%",
            "+2 free days on dry boxes",
            "Quarterly credit note",
          ],
          [
            "Strategic Terminal",
            "Over 60,000 TEU",
            "8.5%",
            "5.5%",
            "+2 free days dry; +12 h reefer",
            "Semi-annual reconciliation",
          ],
        ],
      },
    ],
  },

  "05-Warehouse-Safety-Review.pdf": {
    kind: "pdf",
    pages: [
      {
        title: "Meridian Logistics — Annual Warehouse Safety Review (FY 2026) — Page 1",
        paragraphs: [
          "Document ID: HSE-WH-2026-09. Compiled by Regional Health, Safety, and Environment on 2 November 2026 across all six Meridian regional warehouses totaling 410,000 square metres of racked storage and cross-dock floor space. The review evaluates injury trends, forklift traffic controls, fire suppression readiness, ergonomics, and pallet-rack structural integrity.",
          "Total recordable incident rate declined from 2.41 per 200,000 worked hours in FY 2025 to 1.68 in FY 2026 across 2,460 regional employees. Lost-time injuries fell from 19 cases to 11 cases, with zero fatalities and zero permanent-disability incidents. Soft-tissue strains during manual carton breakdown accounted for 6 of the 11 lost-time events, prompting procurement of 28 vacuum-assist lift arms for Midtown Hub and Estuary Store.",
          "Pedestrian-forklift separation barriers were extended by 1,850 linear metres during Q2, and blue spotlight projection kits are now active on all 214 reach trucks and counterbalance forklifts. Automated speed-zoning beacons cap travel speeds at 8 km/h inside cross-dock aisles and 12 km/h along perimeter transfer corridors, reducing near-contact incidents at blind corners by 47%.",
          "Fire-protection contractors completed 24 quarterly sprinkler flow tests, 12 riser valve overhauls, and 12 full-depot smoke-evacuation drills, achieving an average muster completion time of 3 minutes 42 seconds across day and night shifts. All 186 portable foam and CO2 extinguishers passed September hydro-testing with updated tamper seals.",
        ],
      },
      {
        title: "Meridian Logistics — Annual Warehouse Safety Review (FY 2026) — Page 2",
        paragraphs: [
          "Pallet-Rack Structural Integrity Programme: High-bay selective and drive-in racking supports 198,400 pallet positions up to 11.5 metres high. Following a strict colour-coded damage protocol (green monitor, amber repair within 14 days, red immediate offload), site safety officers closed 1,264 pallet-rack structural inspections with zero unresolved critical findings.",
          "Across those inspections, teams logged 186 green cosmetic scuffs, 47 amber upright-protector replacements, and 9 red beam-deflection events where adjacent bays were immediately offloaded and braced within two hours. Every red and amber ticket closed with signed structural-engineer sign-off and anchor-bolt torque verification before bay re-entry.",
          "Rack-end guardrails absorbed 31 low-speed reach-truck contacts without transmitting load deformation to upright frames. North Port and East Freight Yard piloted impact-sensing accelerometers on 64 aisle-end columns, cutting unreported bump latency from 3.4 days to under 15 minutes and feeding real-time alerts to shift supervisors' tablets.",
          "Dock-lock interlocks underwent bi-monthly testing across 142 loading doors. Three hydraulic restraint hooks at South Ridge were replaced ahead of failure after routine pressure-gauge checks flagged slow lock engagement below 1,450 psi. Trailer-creep warning strobes synchronized with interior traffic lights are now live at 100% of live-load docks.",
        ],
      },
      {
        title: "Meridian Logistics — Annual Warehouse Safety Review (FY 2026) — Page 3",
        paragraphs: [
          "Battery Charging Rooms and Chemical Segregation: Lithium-ion traction battery zones at all six depots passed infrared thermal sweeps and hydrogen-ventilation airflow audits in September. Eyewash stations and emergency drench showers passed weekly flush checks with 99.7% logged compliance. Spill-containment berms inside hazardous-goods cages hold 115% of largest-container capacity, exceeding the 110% statutory threshold.",
          "Near-miss reporting climbed 34% year over year to 418 voluntary submissions after mobile QR terminals were mounted near every breakroom exit. Management tracks higher near-miss participation as a leading indicator of hazard visibility rather than rising risk; 92% of submitted hazards were remediated within ten working days, and 14 site-wide engineering fixes originated directly from floor-team suggestions.",
          "Ergonomic assessments at high-velocity pick-and-pack benches led to motorized height-adjustable conveyor tables at North Port, lowering repetitive wrist-flexion scores by 31% in follow-up physiotherapy audits.",
          "Priority Capital Actions for FY 2027: HSE recommends $420,000 in safety capex covering anti-fatigue floor matting at 18 packing benches, automated wheel-chock sensors at 26 legacy dock doors in Estuary Store, acoustic backing alarms on 14 yard shunters, and upgraded LED aisle luminaires raising floor-level illumination from 220 lux to 310 lux.",
        ],
      },
    ],
  },

  "06-Customs-Brokerage-Brief.md": {
    kind: "markdown",
    markdown: `# Customs Brokerage and Electronic Manifesting Brief — FY 2026

Issued by Trade Compliance & Customs Operations, 10 November 2026. Covers import/export declarations, duty-drawback administration, and bonded warehouse reconciliation across Meridian Logistics' four bonded gateways (Meridian Quay, West Basin, North Railport, and Inland Bonded Park).

## Electronic Manifesting Rollout and Release Speed

Between January and October 2026, Meridian transitioned 94.6% of bonded parcel and LCL house bills onto direct API pre-arrival manifesting with national customs authorities, up from 61.8% in FY 2025. Automated HS-code validation now flags missing country-of-origin certificates, dual-use licensing triggers, and invoice valuation mismatches 18 hours before vessel arrival rather than after port discharge.

Median customs release time for pre-cleared bonded parcels fell to 4.35 hours after electronic manifesting, compared with 11.80 hours during the manual PDF-entry baseline in FY 2025. Full-container import entries cleared in a median of 6.10 hours, while green-lane trusted-trader consignments averaged 1.85 hours from discharge scan to gate-out authorization. Express air-to-road transshipment parcels cleared in 2.40 hours under simplified courier manifests.

## Gateway Clearance Breakdown

| Bonded Gateway | Annual Declarations | API Pre-Arrival Share | Physical Exam Rate | Accuracy Score | Avg. Hold Cost ($) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Meridian Quay | 48,920 | 96.2% | 2.1% | 99.4% | 148 |
| West Basin | 27,150 | 93.8% | 2.6% | 99.1% | 162 |
| North Railport | 19,640 | 95.1% | 1.4% | 99.6% | 118 |
| Inland Bonded Park | 15,390 | 91.5% | 1.9% | 98.9% | 134 |

Total declarations processed reached 111,100 entries with a first-pass customs accuracy rate of 99.3%, avoiding $184,000 in late-amendment and demurrage penalties relative to prior-year run rates. Physical examination referrals dropped from 3.1% to 2.05% network-wide after three consecutive clean post-clearance audits by port customs inspectors.

## Bonded Inventory Audits and Duty Drawback

Quarterly bonded-warehouse cycle counts reconciled 99.94% of dutiable SKU quantities across 14,200 active bonded pallets held at Inland Bonded Park and Meridian Quay Shed 4. Only nine minor count variances (representing $4,120 in duty exposure) required supplemental adjustment entries, all closed within five working days of discovery.

Post-entry duty-drawback filings recovered $1.12 million for re-exported industrial components and medical sub-assemblies within an average 38-day refund window, up from $790,000 recovered in FY 2025. Automated lot-number tracing now links inbound warehouse receipts directly to outbound export bills of lading, cutting broker document-assembly effort from 55 minutes to 12 minutes per claim.

## Regulatory Updates for FY 2027

Starting 1 March 2027, revised electronic security filing rules require 10-digit tariff subheadings, verified manufacturer postal codes, and UN battery-test summary links on all inbound chemical and lithium-cell shipments. Brokerage teams have already updated EDI templates for 88 of our top 100 importers, with the remaining 12 scheduled for sandbox validation in December. Compliance staff also completed 14 client tariff-classification workshops covering preferential free-trade origin documentation across coastal machinery exporters.

## Broker Productivity and Exception Queue Management

Licensed customs brokers averaged 19.4 cleared declarations per shift in Q4 versus 13.6 per shift prior to automated document optical-capture deployment. Exception queues are triaged into three priority lanes—cold-chain life sciences (15-minute SLA), just-in-time factory parts (45-minute SLA), and general retail imports (3-hour SLA)—ensuring time-critical hospital supplies never stall behind routine valuation queries.
`,
  },

  "07-Supplier-Contract-Summary.docx": {
    kind: "docx",
    header: "Meridian Procurement & Carrier Management — FY 2026",
    blocks: [
      { text: "Master Linehaul Carrier Contract Summary — FY 2026", heading: 1 },
      {
        text: "Prepared by Strategic Sourcing, 8 November 2026. Meridian Logistics supplements its owned 420-tractor fleet with 18 contracted master linehaul carriers covering overflow coastal trunking, cross-border shuttles, specialized flatbed runs, and peak-season retail surges. Total external linehaul spend reached $21.60 million across 58,400 tendered loads in FY 2026, representing 34.6% of total corridor linehaul kilometres.",
      },
      { text: "Tiered Rebate Structure and Spend Concentration", heading: 2 },
      {
        text: "To reward reliable tender acceptance while preserving downward rate discipline, our top six core carriers operate under harmonized three-year master agreements effective through 31 December 2028. Base volume tiers earn a 6.50% rebate above $1.50 million in annual spend and a 12.25% rebate above $3.00 million. Master carrier agreements trigger a 19.75% volume rebate once annual linehaul tenders pass the tier ceiling.",
      },
      {
        text: "Two core carriers—Coastal Haulage Partners ($4.85 million spend, 13,120 loads) and Northstar Freight Lines ($4.40 million spend, 11,840 loads)—crossed the $4.20 million tier ceiling during October, accruing $1.83 million in combined year-end rebates payable via Q1 2027 credit notes. The remaining four core carriers sit between $2.10 million and $3.65 million in annualised billings, while twelve secondary regional hauliers split the remaining $4.75 million.",
      },
      {
        text: "Contracted linehaul rates averaged $1.92 per loaded kilometre before fuel surcharges, 7.8% below spot-market averages recorded during September–October peak weeks. Keeping 84% of external loads inside fixed-rate routing guides protected $1.24 million in gross margin against fourth-quarter spot-rate spikes.",
      },
      { text: "Service-Level Clauses, Detention, and Fuel Indexation", heading: 2 },
      {
        text: "Primary tender acceptance must average at least 94.0% over any rolling 30-day window, with on-time pickup and delivery thresholds set at 96.0% for scheduled retail replenishment and 98.0% for healthcare lanes. Carriers falling below 92.0% punctuality for two consecutive months forfeit 2.5 percentage points of quarterly rebate accrual and enter a 60-day corrective action plan.",
      },
      {
        text: "Fuel surcharges adjust every Tuesday against the regional wholesale diesel benchmark using a 3.2 km/litre baseline consumption factor. Detention compensation begins after 120 minutes of documented live-load delay at $65 per hour, capped at $390 per trailer stop. Drop-and-hook trailer pools at North Port and East Freight Yard eliminated $142,000 in annual live-load detention charges.",
      },
      { text: "Insurance, Compliance Audits, and 2027 Renewal Calendar", heading: 2 },
      {
        text: "Every contracted carrier maintains $5.0 million in general liability coverage, $1.0 million in cargo legal liability per occurrence, and verified workers' compensation certificates audited semi-annually. Fleet-safety scorecards require satisfactory highway inspection ratings and electronic logging compliance across 100% of dispatched tractors.",
      },
      {
        text: "Five secondary regional carrier contracts representing $3.15 million in annual spend expire on 30 June 2027. Strategic Sourcing will issue RFP packs on 15 February 2027 targeting a 4.0% linehaul rate compression on under-utilized southbound lanes and adding mandatory telematics API feeds for automated ETA tracking.",
      },
      {
        text: "Quarterly business reviews with all six core carriers track trailer-pool utilization, claims frequency per thousand loads, and invoice-to-manifest billing accuracy. Electronic self-billing adopted by four of the six core partners cut freight-audit invoice exceptions from 6.2% to 1.4% and shortened payment turnaround to net 25 days in exchange for a 0.75% early-settlement discount.",
      },
    ],
  },

  "08-Depot-Energy-Ledger.xlsx": {
    kind: "xlsx",
    sheets: [
      {
        name: "Depot_Electricity_FY2026",
        rows: [
          [
            "Depot Name",
            "Floor Area (sq m)",
            "Grid Import (MWh)",
            "HVAC & Cold Storage (MWh)",
            "Lighting & Controls (MWh)",
            "EV & MHE Charging (MWh)",
            "Peak Demand (kW)",
            "Annual Energy Cost (USD)",
          ],
          ["North Port", 92000, 3140, 1280, 610, 1250, 815, 367380],
          ["West Bay Cold Hub", 68000, 4420, 3190, 480, 750, 1140, 508300],
          ["East Freight Yard", 84000, 2680, 940, 590, 1150, 720, 310880],
          ["South Ridge Depot", 56000, 1910, 620, 430, 860, 510, 223470],
          ["Estuary Store", 48000, 1620, 510, 390, 720, 445, 187920],
          ["Midtown Hub", 62000, 2890, 780, 520, 1590, 790, 338130],
          ["Network Total", 410000, 16660, 7320, 3020, 6320, 4420, 1936080],
        ],
      },
      {
        name: "Solar_Generation_Summary",
        rows: [
          [
            "Depot / Roll-Up",
            "Array Capacity (kWp)",
            "Inverter Bays",
            "Annual Generation (MWh)",
            "Self-Consumed Share",
            "CO2 Avoided (tonnes)",
            "Audit & Metering Notes",
          ],
          [
            "North Port",
            1240,
            12,
            1482,
            "89.4%",
            563,
            "East & west roof arrays cleaned in April and September; revenue meter calibrated",
          ],
          [
            "West Bay Cold Hub",
            980,
            10,
            1196,
            "97.2%",
            454,
            "High daytime cold-room baseload absorbs nearly all solar output on site",
          ],
          [
            "East Freight Yard",
            1120,
            11,
            1340,
            "86.1%",
            509,
            "186 MWh exported to local grid during Sunday lulls under net-metering credit",
          ],
          [
            "South Ridge Depot",
            760,
            8,
            914,
            "84.5%",
            348,
            "Inverter bay 4 cooling fan replaced during July preventative inspection",
          ],
          [
            "Estuary Store",
            620,
            6,
            738,
            "88.0%",
            280,
            "Coastal salt-mist wash schedule set every 90 days to preserve panel yield",
          ],
          [
            "Midtown Hub",
            640,
            7,
            758,
            "93.6%",
            288,
            "Paired with 400 kWh depot battery for 16:00–19:00 demand-charge shaving",
          ],
          [
            "All Regional Depots (Total)",
            5360,
            54,
            6428,
            "90.1%",
            2442,
            "Annual rooftop solar generation across all regional depots reached 6,428 MWh.",
          ],
        ],
      },
      {
        name: "Monthly_Meter_Log",
        rows: [
          [
            "Month",
            "Grid Import (MWh)",
            "Solar Yield (MWh)",
            "Peak Load (kW)",
            "Off-Peak Share",
            "Blended Rate (USD/kWh)",
            "Site Telemetry Note",
          ],
          [
            "Jan 2026",
            1590,
            310,
            4380,
            "44.2%",
            0.122,
            "Dock air-curtains and yard trace heating elevated winter load",
          ],
          [
            "Feb 2026",
            1440,
            355,
            4290,
            "45.0%",
            0.121,
            "Shorter billing month; cold-chain defrost timers optimized",
          ],
          [
            "Mar 2026",
            1480,
            455,
            4160,
            "46.1%",
            0.12,
            "Spring irradiance rebound lifted midday solar self-supply",
          ],
          [
            "Apr 2026",
            1340,
            570,
            3980,
            "47.4%",
            0.117,
            "LED high-bay motion retrofits completed across South Ridge",
          ],
          [
            "May 2026",
            1310,
            645,
            3940,
            "48.2%",
            0.116,
            "Mild ambient temperatures lowered HVAC compressor cycling",
          ],
          [
            "Jun 2026",
            1330,
            675,
            4110,
            "47.9%",
            0.115,
            "Summer chilled-chamber load rose 12% during coastal warm spell",
          ],
          [
            "Jul 2026",
            1450,
            745,
            4420,
            "46.8%",
            0.115,
            "Annual peak demand set at West Bay during 34 C afternoon heat",
          ],
          [
            "Aug 2026",
            1460,
            720,
            4360,
            "47.3%",
            0.115,
            "Battery dispatch shaved 195 kW off Midtown afternoon tariff peak",
          ],
          [
            "Sep 2026",
            1380,
            675,
            4190,
            "49.1%",
            0.115,
            "Autumn volume ramp absorbed without breaching transformer limits",
          ],
          [
            "Oct 2026",
            1320,
            518,
            4050,
            "51.4%",
            0.114,
            "Smart EV load balancer shifted 82% of van charging after 23:00",
          ],
          [
            "Nov 2026 (Est.)",
            1270,
            410,
            4090,
            "52.0%",
            0.114,
            "Projected from first 12 days of automated sub-meter feeds",
          ],
          [
            "Dec 2026 (Est.)",
            1290,
            350,
            4210,
            "51.8%",
            0.114,
            "Includes seasonal winter-storm standby battery conditioning",
          ],
        ],
      },
      {
        name: "Efficiency_Projects_2027",
        rows: [
          [
            "Project Code",
            "Depot",
            "Upgrade Scope",
            "Capex (USD)",
            "Est. Annual Savings (MWh)",
            "Target Live Date",
          ],
          [
            "ENG-27-01",
            "Estuary Store",
            "420 kWp south roof solar expansion & smart inverter",
            495000,
            510,
            "2027-06-30",
          ],
          [
            "ENG-27-02",
            "West Bay Cold Hub",
            "Variable-frequency drives on 6 ammonia condensers",
            285000,
            390,
            "2027-04-15",
          ],
          [
            "ENG-27-03",
            "North Port",
            "600 kWh stationary battery for night-shift EV peak shaving",
            360000,
            185,
            "2027-08-01",
          ],
          [
            "ENG-27-04",
            "East Freight Yard",
            "Rapid-close insulated cross-dock doors (14 bays)",
            192000,
            240,
            "2027-05-20",
          ],
          [
            "ENG-27-05",
            "South Ridge Depot",
            "Smart sub-metering across 8 high-bay aisles & dock heaters",
            84000,
            115,
            "2027-03-31",
          ],
          [
            "ENG-27-06",
            "Midtown Hub",
            "High-efficiency heat-pump retrofit for dispatch offices",
            148000,
            165,
            "2027-09-15",
          ],
        ],
      },
      {
        name: "Utility_Tariff_Parameters",
        rows: [
          [
            "Depot",
            "Utility Provider",
            "Peak Rate (USD/kWh)",
            "Off-Peak Rate (USD/kWh)",
            "Demand Charge (USD/kW)",
            "Contract Expiry",
          ],
          ["North Port", "Coastal Grid Corp", 0.146, 0.089, 14.2, "2028-12-31"],
          ["West Bay Cold Hub", "Coastal Grid Corp", 0.142, 0.086, 13.8, "2028-12-31"],
          ["East Freight Yard", "Harbour Power Co", 0.144, 0.088, 14.0, "2027-12-31"],
          ["South Ridge Depot", "Upland Energy", 0.149, 0.091, 14.5, "2027-06-30"],
          ["Estuary Store", "Coastal Grid Corp", 0.145, 0.088, 13.9, "2028-12-31"],
          ["Midtown Hub", "Metro Electric", 0.151, 0.092, 15.1, "2027-12-31"],
        ],
      },
    ],
  },

  "09-Rail-Intermodal-Study.pdf": {
    kind: "pdf",
    pages: [
      {
        title: "Meridian Logistics — Inland Rail Intermodal Corridor Study — Page 1",
        paragraphs: [
          "Study Reference: NET-RAIL-2026-04. Prepared by Network Planning, 28 October 2026. This study evaluates modal shift from highway tractors to double-stack container trains operating along the 640-kilometre Meridian Inland Loop linking North Port, North Railport, Cedar Junction, Pine Pass, and Valley Terminal.",
          "Twenty-four weekly scheduled departures run in fixed 96-slot consists, providing 2,304 forty-foot equivalent container slots per week across both directions. Over the past twelve months, total intermodal lift volume reached 88,420 containers, removing roughly 44.2 million highway tractor-kilometres from congested coastal motorways and easing driver recruitment pressure on overnight trunk lanes.",
          "Highway diesel costs and driver-hours restrictions have widened rail's linehaul advantage on hauls exceeding 420 kilometres. Door-to-door rail-plus-drayage cost averaged $1,185 per 40-foot box versus $1,410 for solo truckload carriage, saving $225 per load while adding 6.5 hours to total transit time. Retail replenishment accounts with 48-hour delivery windows accounted for 61% of modal conversions.",
          "Terminal drayage turn times averaged 39 minutes at North Railport and 44 minutes at Valley Terminal, aided by optical character-recognition gate portals commissioned in March. Automated pre-gate container-number validation cut clerk dispute queues from 14 minutes to 2.5 minutes per incoming tractor.",
        ],
      },
      {
        title: "Meridian Logistics — Inland Rail Intermodal Corridor Study — Page 2",
        paragraphs: [
          "Slot Utilization and Directional Balance: Double-stack rail intermodal departures reached 73.8% average container slot utilization across the inland loop. Eastbound import trains departing North Port averaged 84.6% utilization, whereas westbound return consists averaged 63.0% due to lighter backhaul manufacturing volume.",
          "Seasonal demand pushed eastbound slot occupancy to 91.4% during September and October, forcing dispatchers to roll 310 lower-priority dry boxes onto supplementary road shuttles. Conversely, February winter lulls dipped blended utilization to 64.2%, highlighting headroom for targeted backhaul pricing and repositioning discounts on empty marine boxes.",
          "Well-car dwell at intermediate sidings dropped from 4.8 hours to 2.9 hours after the host railroad activated automated siding-switch telemetry on 12 passing loops. Schedule adherence within a 90-minute arrival window improved from 86.5% in FY 2025 to 91.2% in FY 2026, with weather-related rockfall clearances near Pine Pass responsible for 62% of remaining delays.",
          "Carbon accounting verified 0.028 kg CO2e per tonne-kilometre on double-stack rail compared with 0.089 kg CO2e per tonne-kilometre on diesel highway tractors, avoiding 14,600 tonnes of Scope 1 and Scope 3 freight emissions over the twelve-month operating period.",
        ],
      },
      {
        title: "Meridian Logistics — Inland Rail Intermodal Corridor Study — Page 3",
        paragraphs: [
          "Backhaul Commercial Strategy and Margin Sensitivity: Closing half of the westbound empty-slot gap—lifting blended utilization toward 81.0%—would improve annual intermodal operating margin by $1.95 million without adding locomotive power or crew starts. Sales teams are pitching discounted 48-hour westbound rates ($890 all-in) to regional grain-milling, kiln-dried timber, and recycled-paper exporters near Valley Terminal.",
          "Empty marine container repositioning partnerships with two ocean lines added 4,900 billable westbound moves in Q3, offsetting 38% of rail trackage fees on lightly loaded Tuesday departures. Expanding that arrangement to a third ocean carrier could add another 3,200 moves in FY 2027.",
          "Two infrastructure constraints limit further frequency expansion: rubber-tired gantry crane power capacity at Cedar Junction (requiring a $1.35 million substation feeder upgrade) and chassis pool shortages during Monday morning import peaks. Leasing 160 additional 40-foot tri-axle chassis for FY 2027 is budgeted at $384,000 annually.",
          "Recommendation: Retain the 24-departure base timetable through Q2 2027, add two seasonal Friday night trains during September–November, tie master shipper volume commitments to balanced round-trip slot allocations, and complete Cedar Junction feeder engineering by April 2027.",
        ],
      },
    ],
  },

  "10-Staff-Training-Report.docx": {
    kind: "docx",
    header: "Meridian People & Operational Readiness — FY 2026",
    blocks: [
      { text: "Regional Staff Training and Certification Report — FY 2026", heading: 1 },
      {
        text: "Prepared by Learning & Compliance Operations, 5 November 2026. Meridian Logistics employs 2,460 full-time and regular part-time depot operators, linehaul drivers, customs specialists, and maintenance technicians across its six regional hubs. Total formal training investment reached $1.48 million in FY 2026, averaging 31.4 instructional hours per employee (up from 26.8 hours in FY 2025).",
      },
      { text: "Hazardous-Materials and Dangerous-Goods Licensing", heading: 2 },
      {
        text: "Handling lithium batteries, industrial solvents, aerosols, and medical dry-ice parcels requires statutory ADR/IMDG road-and-warehouse certification renewed every 24 months. Annual hazardous-materials certification records list 892 active licensed operators across all regional depots, up 74 operators from FY 2025 following targeted cross-training on night cross-dock shifts.",
      },
      {
        text: "Certification pass rates on first examination reached 94.8% after practical spill-kit drills, segregation-table exercises, and placarding simulations were moved onto depot training floors rather than off-site classrooms. Renewal tracking flags expiring licences 90 days ahead of lapse and locks uncertified badges out of hazardous-goods scan guns; zero operators worked uncertified shifts during the reporting year.",
      },
      { text: "Equipment Licensing and Cold-Chain Qualification", heading: 2 },
      {
        text: "Forklift and reach-truck practical re-assessments certified 618 warehouse operators, with 142 completing narrow-aisle turret-truck endorsements for North Port's high-bay expansion and 58 earning heavy-container yard-shunter permits. Practical assessments require zero pallet-contact faults across a 25-minute slalom and high-rack retrieval course.",
      },
      {
        text: "In parallel, 215 drivers and dock leads finished Good Distribution Practice (GDP) cold-chain modules covering excursion escalation, pre-cooling verification, and cellular data-logger audits. Mystery-audit drills across West Bay and Midtown Hub scored 96.4% procedural accuracy on mock thermal alarms.",
      },
      { text: "Driver Onboarding, Retention, and Supervisory Bench", heading: 2 },
      {
        text: "New-hire onboarding for urban delivery drivers pairs 16 hours of classroom defensive driving with 24 hours of mentored route riding, including regenerative-braking range coaching on electric delivery vans. Ninety-day retention among newly hired drivers climbed from 78.4% in FY 2025 to 85.6% in FY 2026, trimming annual recruitment spend by $215,000.",
      },
      {
        text: "Forty-eight shift leads graduated from the Meridian Frontline Leadership Academy, covering fatigue management, dock-load balancing, and incident root-cause interviews. Internal promotions filled 71% of open supervisor roles during FY 2026.",
      },
      { text: "FY 2027 Curriculum Priorities", heading: 2 },
      {
        text: "Next year's $1.62 million training budget adds high-voltage electric-van workshop isolation training for 44 depot mechanics, automated customs-portal exception drills for 68 brokerage clerks, rail-ramp twist-lock safety certification for 35 drayage drivers, and bilingual English/Mandarin safety signage refreshers across West Bay and North Port.",
      },
      {
        text: "Learning Operations also audits external training vendors annually against completion times, practical scoring rubrics, and post-course incident rates. Depots whose staff logged more than 35 instructional hours per head recorded 28% fewer pallet-handling exceptions during peak autumn waves than sites hovering near the 24-hour baseline.",
      },
    ],
  },

  "11-Claims-Loss-Register.md": {
    kind: "markdown",
    markdown: `# Cargo Claims and Loss Register Summary — FY 2026

Compiled by Risk & Cargo Claims, 12 November 2026. Summarizes insured cargo loss, concealed damage, temperature spoilage, and shortage claims closed between 1 November 2025 and 31 October 2026 across all Meridian Logistics operating units and contracted linehaul partners.

## Annual Loss Ratio and Claim Volume

Gross insured shipment value handled across the network totaled $412.0 million over the twelve-month register window. Settled cargo damage and shortage claims represented 0.37% of gross insured shipment value, equivalent to $1.524 million in net payouts after salvage recoveries of $196,000 and third-party carrier subrogation of $248,000. This outperformed our 0.45% underwriting target by 8 basis points and improved upon the 0.43% loss ratio recorded in FY 2025.

Total closed claim files numbered 1,084 cases—fewer than 0.8 claims per thousand billed consignments. Median cycle time from dockside incident notice to final credit-note settlement fell to 6.5 business days (down from 11.2 business days in FY 2025) after mobile photo-capture evidence was linked directly to warehouse management barcode scans. Claims under $500 are now auto-adjudicated within 48 hours whenever dock exception photos match bill-of-lading exceptions.

## Breakdown by Root Cause

| Loss Category | Closed Claims | Net Payout ($k) | Share of Payout | Average Claim ($) | YoY Payout Change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Forklift & Handling Impact | 412 | 564.0 | 37.0% | 1,369 | -11.4% |
| Concealed Packaging Crush | 298 | 381.0 | 25.0% | 1,279 | -8.2% |
| Short-Shipped / Mis-Routed | 236 | 320.0 | 21.0% | 1,356 | -14.7% |
| Water / Weather Ingress | 89 | 167.5 | 11.0% | 1,882 | -4.1% |
| Cold-Chain Spoilage | 49 | 91.5 | 6.0% | 1,867 | -19.6% |

Handling impact remained the largest loss driver, concentrated on fragile glass-bottled beverages and unstrapped mixed retail pallets transiting Midtown Hub. Requiring stretch-wrap corner boards on high-stack pallets above 1.6 metres cut fourth-quarter handling claims by 22% compared with Q1.

## Subrogation, Prevention, and Insurance Renewal

Carrier subrogation recovery rates rose from 54% to 68% following standardized OS&D (over, short, and damaged) digital handoff signatures at cross-dock transfer gates. Sixteen high-frequency packaging-crush lanes underwent joint shipper carton-strength reviews, eliminating $118,000 in annualized repeat breakage.

On the strength of two consecutive loss-ratio declines, Meridian's cargo legal liability insurer offered a 4.5% premium reduction for the 2027 policy year while maintaining the $25,000 per-occurrence deductible and $5.0 million single-conveyance limit.

## Depot-Level Claims Frequency

North Port (0.64 claims per thousand consignments) and South Ridge (0.59 per thousand) posted the cleanest handling records in the network after introducing cushioned pallet-stop rails on inbound dock rollers. Midtown Hub remained highest at 1.08 claims per thousand due to dense multi-stop retail sortation, though its fourth-quarter run rate improved to 0.84 after corner-board enforcement and additional night-shift quality checkers went live.
`,
  },

  "12-Winter-Contingency-Playbook.md": {
    kind: "markdown",
    markdown: `# Northern Corridor Winter Contingency Playbook — 2026/27

Maintained by Network Dispatch & Resilience, revised 9 November 2026. Establishes trigger thresholds, staging reserves, rerouting protocols, and crew welfare rules for freezing rain, coastal gales, and sub-zero corridor disruptions between 15 November 2026 and 31 March 2027.

## Weather Alert Tiers and Dispatch Triggers

Operations monitors national meteorological advisories, bridge anemometers, and highway road-surface sensors every three hours across three northern staging yards (Pine Pass, Cedar Junction, and Northridge).

- **Tier 1 — Advisory (0 C to -4 C or 50 km/h gusts):** Pre-treat dock aprons and yard ramps 4 hours before morning dispatch; shift fragile LCL freight onto covered dry vans; enforce 10-minute air-brake moisture purges during pre-trip checks; issue 12-hour customer ETA advisories.
- **Tier 2 — Corridor Restriction (-5 C to -12 C, freezing rain, or > 15 cm snowfall):** Suspend double-trailer configurations on mountain passes; cap highway linehaul speeds at 65 km/h; activate alternate rail-shuttle bookings where siding switches remain clear; mandate winterized diesel blends treated down to -26 C cold-filter plugging point.
- **Tier 3 — Highway Closure (below -12 C with whiteout or official pass closure):** Hold outbound tractors at staging yards; prioritize hospital pharmaceuticals and chilled biologics via cleared coastal detour routes with dual-driver relief teams; suspend non-urgent spot brokerage dispatches until highway patrol confirms two cleared lanes.

## De-Icing Inventory and Yard Equipment Readiness

Northern staging yards hold 542 tonnes of liquid de-icing reserve ready for sub-zero corridor disruptions, stored in heated 25,000-litre double-walled tanks to prevent crystallization down to -28 C. Allocation stands at 210 tonnes at Pine Pass, 184 tonnes at Cedar Junction, and 148 tonnes at Northridge, supplemented by 310 tonnes of bagged rock salt and 65 tonnes of traction grit for pedestrian walkways and dock-leveller pits.

| Staging Yard | Liquid De-Icer (t) | Bagged Salt (t) | Brine Trucks | Plow Attachments | Standby Power (kVA) | Heated Crew Bunks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pine Pass | 210 | 125 | 2 | 3 | 350 | 20 |
| Cedar Junction | 184 | 105 | 2 | 3 | 350 | 16 |
| Northridge | 148 | 80 | 2 | 3 | 350 | 12 |

All 45 sets of automatic tire-chain kits per yard (135 sets total) passed tension and link inspection on 25 October 2026. Standby diesel generators (350 kVA per yard) completed four-hour full-load transfer tests in October, guaranteeing uninterrupted reefer plug-in power and fuel-island pumping for up to 72 hours during grid ice storms.

## Communications, Crew Welfare, and Post-Storm Recovery

When Tier 2 or Tier 3 triggers activate, Central Dispatch opens a dedicated 24-hour bridge staffed by four senior planners, two carrier-liaison coordinators, and one customer-communications lead issuing automated portal updates every two hours. Driver rest cabins across the three staging yards provide 48 heated bunks and 72-hour hot-meal rations so stranded crews never exceed legal hours-of-service limits waiting for passes to reopen.

Post-storm recovery prioritizes backlog clearance within 36 hours by adding Sunday cross-dock shifts across all six regional depots and releasing pre-negotiated overflow rail slots at North Railport. Annual tabletop exercises completed on 3 November 2026 tested a simulated 28-hour Pine Pass closure alongside a regional grid outage, confirming full dispatch failover to the backup communications node at South Ridge within 9 minutes.

## Customer Priority Tiers and Cold-Weather Equipment Checks

Shippers holding Tier-A medical, blood-plasma, or utility-restoration contracts receive automatic first-wave allocation once highway patrol lifts pass closures, followed by perishable retail replenishment (Tier-B) and standard industrial dry freight (Tier-C). Starting 1 November, depot workshops also verify engine block-heater cords, windshield de-icer pumps, and insulated battery blankets on every tractor assigned to northbound runs above 400 metres elevation.
`,
  },
};
