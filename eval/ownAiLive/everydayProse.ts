/**
 * Deterministic, varied, non-templated prose composer in English and Simplified Chinese for the
 * `everyday` 300-page PDF (#4392), plus line-wrapping shared with the Folder PDF builders.
 *
 * Every paragraph is assembled from chapter-specific engineering/operations vocabulary and 16
 * distinct rhetorical structures driven by a seeded PRNG, with a uniqueness guard ensuring zero
 * paragraphs repeat even after digits are stripped. Background prose avoids decimal and multi-digit
 * figures so planted facts cannot collide with background text.
 */
import type { PromptLang } from "./fixtures";

interface ChapterLexicon {
  readonly title: string;
  readonly subtopics: readonly string[];
  readonly facilities: readonly string[];
  readonly assets: readonly string[];
  readonly challenges: readonly string[];
  readonly methods: readonly string[];
  readonly teams: readonly string[];
  readonly outcomes: readonly string[];
  readonly seasons: readonly string[];
  readonly frameworks: readonly string[];
}

const CHAPTERS_EN: readonly ChapterLexicon[] = [
  {
    title: "Water Supply and Treatment Networks",
    subtopics: [
      "Catchment Intake Screening",
      "Clarifier Basin Hydraulics",
      "Membrane Backwash Cycles",
      "Distribution Pressure Zoning",
      "Reservoir Valve Telemetry",
      "Chlorine Residual Balancing",
      "Trunk Main Rehabilitation",
      "Service Line Replacement",
    ],
    facilities: [
      "Alder Ridge treatment works",
      "Millbrook intake station",
      "Westgate booster gallery",
      "Oakvale storage reservoir",
      "Linden Creek pumping house",
      "Brampton filtration hall",
      "Highfield gravity main",
      "Redstone balancing tank",
    ],
    assets: [
      "butterfly isolation valves",
      "variable-speed intake pumps",
      "ultrafiltration skids",
      "inline turbidity probes",
      "ductile-iron trunk mains",
      "cathodic protection rectifiers",
      "pressure-reducing chambers",
      "surge-relief bladders",
    ],
    challenges: [
      "autumn leaf-litter loading along raw-water screens",
      "pressure transients during overnight tank refills",
      "mineral scaling across older cast-iron bends",
      "elevated turbidity following rapid highland snowmelt",
      "ground-heave stress along clay-soil trench beds",
      "sporadic telemetry dropouts in deep valve vaults",
      "biofilm regrowth at dead-end suburban loops",
      "corrosive groundwater seepage around flange bolts",
    ],
    methods: [
      "acoustic correlation sweeps",
      "step-test flow logging",
      "coupons corrosion profiling",
      "dye-tracer residence checks",
      "ultrasonic wall-thickness scans",
      "unidirectional flushing runs",
      "jar-test coagulant tuning",
      "closed-circuit camera crawls",
    ],
    teams: [
      "hydraulics operations engineers",
      "night-shift leak crews",
      "water-quality lab analysts",
      "telemetry control technicians",
      "civil trenching supervisors",
      "process automation leads",
    ],
    outcomes: [
      "steadier pressure across elevated hillside zones",
      "shorter isolation windows during scheduled repairs",
      "fewer emergency main-break callouts overnight",
      "clearer filter effluent during storm surges",
      "longer intervals between membrane chemical cleans",
      "tighter reconciliation between metered and billed supply",
    ],
    seasons: [
      "spring thaw",
      "late summer dry spell",
      "autumn leaf fall",
      "deep winter freeze",
      "early monsoon showers",
    ],
    frameworks: [
      "municipal drinking-water quality standards",
      "regional catchment abstraction compacts",
      "provincial asset-management audit rules",
      "drinking-water safety plan reviews",
    ],
  },
  {
    title: "Public Transit and Rail Corridors",
    subtopics: [
      "Traction Power Substations",
      "Turnout Point Heating",
      "Platform Tactile Renewal",
      "Wayside Signal Cabling",
      "Bogie Overhaul Scheduling",
      "Busway Pavement Strengthening",
      "Depot Stabling Logistics",
      "Interchange Crowd Flow",
    ],
    facilities: [
      "Riverbend rail depot",
      "Central viaduct interchange",
      "Eastside bus rapid terminal",
      "Harbourfront light-rail loop",
      "Northgate traction yard",
      "Meadowbrook maintenance shed",
      "Southwark tunnel portal",
      "Hillcrest turnback siding",
    ],
    assets: [
      "overhead catenary tensioners",
      "axle-counter track circuits",
      "electro-hydraulic point machines",
      "wheel-lathe profiling bays",
      "platform screen door actuators",
      "regenerative braking inverters",
      "articulated bus chassis",
      "wayside transponder balises",
    ],
    challenges: [
      "railhead corrugation on tight curved approaches",
      "pantograph carbon wear during wet sleet evenings",
      "headway bunching after arterial traffic detours",
      "ballast fouling near low-lying drainage culverts",
      "door-obstruction retries during peak commuter boarding",
      "thermal expansion creep across exposed steel spans",
      "signalling relay drift inside damp wayside cabinets",
      "brake-pad dust buildup along underground platforms",
    ],
    methods: [
      "geometry-car track sweeps",
      "eddy-current rail flaw scans",
      "infrared catenary inspections",
      "overnight possession audits",
      "dwell-time video sampling",
      "bearing vibration trending",
      "lubrication-box calibration",
      "emergency-brake stop trials",
    ],
    teams: [
      "permanent-way track crews",
      "signalling assurance engineers",
      "rolling-stock fleet planners",
      "dispatch control coordinators",
      "station operations wardens",
      "overhead-line specialists",
    ],
    outcomes: [
      "smoother headway spacing along trunk commuter lines",
      "reduced unscheduled depot withdrawals before rush hour",
      "quieter wheel-rail contact past residential blocks",
      "faster fault turnaround during weekend engineering blocks",
      "clearer platform boarding queues at transfer concourses",
      "lower traction energy loss during off-peak coasting",
    ],
    seasons: [
      "wet autumn leaf season",
      "sub-zero frost mornings",
      "high-heat summer afternoons",
      "holiday shopping rush",
      "spring track-tamping window",
    ],
    frameworks: [
      "rail safety accreditation protocols",
      "accessible transit boarding guidelines",
      "regional timetable punctuality covenants",
      "traction noise abatement codes",
    ],
  },
  {
    title: "Electrical Grid Resilience and Substations",
    subtopics: [
      "Switchgear Arc Mitigation",
      "Feeder Recloser Coordination",
      "Transformer Oil Diagnostics",
      "Underground Duct Thermal Limits",
      "Substation Battery Banks",
      "Vegetation Clearance Corridors",
      "Harmonic Filter Commissioning",
      "Black-Start Readiness",
    ],
    facilities: [
      "Ironwood bulk substation",
      "Beacon Hill switching station",
      "Silvercreek feeder vault",
      "Quarry Road capacitor yard",
      "Pinehurst distribution ring",
      "Westshore cable riser",
      "Elmwood transformer bay",
      "Crossroads grid control room",
    ],
    assets: [
      "vacuum circuit breakers",
      "on-load tap changers",
      "cross-linked polyethylene cables",
      "bushing partial-discharge sensors",
      "protective distance relays",
      "pole-mounted auto-reclosers",
      "station DC battery chargers",
      "gas-insulated busbar chambers",
    ],
    challenges: [
      "insulation moisture ingress inside older paper-lead splices",
      "evening peak heating loads on suburban radial feeders",
      "wind-blown tree limbs contacting overhead rural spurs",
      "salt-spray tracking across coastal porcelain insulators",
      "harmonic distortion near heavy industrial welders",
      "substation cooling-fan bearing wear during heatwaves",
      "squirrel and bird bridging around pole transformers",
      "aging relay firmware across legacy protection panels",
    ],
    methods: [
      "dissolved-gas oil sampling",
      "corona ultraviolet imaging",
      "time-domain cable reflectometry",
      "thermal-camera load patrols",
      "relay injection bench testing",
      "LiDAR right-of-way mapping",
      "earth-grid impedance checks",
      "transformer sweep-frequency tests",
    ],
    teams: [
      "high-voltage protection engineers",
      "live-line maintenance crews",
      "system control dispatchers",
      "cable-jointing technicians",
      "substation commissioning leads",
      "reliability planning analysts",
    ],
    outcomes: [
      "narrower outage footprints during severe wind gusts",
      "faster automated sectionalizing on faulted feeders",
      "longer service life from core transformer windings",
      "steadier voltage profiles along light-industrial spurs",
      "cleaner switching clearances for planned bay work",
      "improved visibility over underground joint temperatures",
    ],
    seasons: [
      "late-summer heat dome",
      "ice-storm glaze watch",
      "spring convective squalls",
      "winter evening peak",
      "autumn line-patrol season",
    ],
    frameworks: [
      "bulk-power reliability standards",
      "electrical safety lockout codes",
      "utility vegetation clearance mandates",
      "grid interconnection rules",
    ],
  },
  {
    title: "Coastal Flood Defenses and Stormwater Drainage",
    subtopics: [
      "Tidal Flap-Gate Maintenance",
      "Culvert Trash-Rack Clearing",
      "Retention Pond Dredging",
      "Seawall Toe Armouring",
      "Permeable Pavement Trials",
      "Outfall Check-Valve Seals",
      "Pump-Station Backup Diesels",
      "Floodplain Gauge Calibration",
    ],
    facilities: [
      "Saltmarsh tidal barrier",
      "Lower Wharf outfall basin",
      "Brookside detention meadow",
      "Gravel Point revetment",
      "Harbour Road stormwater sump",
      "Marshland sluice complex",
      "Channel View levee stretch",
      "Lowtide interceptor gallery",
    ],
    assets: [
      "Archimedes screw pumps",
      "stainless tide-flap hinges",
      "automated bar-screen rakes",
      "rock-armour toe bolsters",
      "ultrasonic crest-level gauges",
      "concrete box culverts",
      "portable dewatering manifolds",
      "sheet-pile cutoff walls",
    ],
    challenges: [
      "silt accumulation reducing wet-well storage volume",
      "king-tide backpressure holding gravity outfalls shut",
      "floating woody debris wedging bar-screen chains",
      "burrowing rodents weakening earthen levee flanks",
      "freeze-thaw spalling on older concrete wingwalls",
      "grease deposits constricting commercial collector lines",
      "salt corrosion on sluice-gate lifting screws",
      "flash runoff overwhelming historic combined sewers",
    ],
    methods: [
      "bathymetric pond surveys",
      "sonar culvert profiling",
      "piezometer embankment readings",
      "full-load backup generator runs",
      "hydrodynamic catchment modeling",
      "dye-check cross-connection sweeps",
      "jet-vac sediment extraction",
      "visual seawall mortar audits",
    ],
    teams: [
      "coastal hydrology engineers",
      "drainage vactor-truck crews",
      "levee inspection wardens",
      "pump-station mechanics",
      "stormwater modeling analysts",
      "emergency sandbag coordinators",
    ],
    outcomes: [
      "faster drawdown of low-lying arterial underpasses",
      "reliable sluice closure during high astronomical tides",
      "reduced sediment export into estuarine channels",
      "lower pump-cavitation risk during cloudburst peaks",
      "earlier flood warnings for waterfront warehouses",
      "preserved structural toe support along exposed headlands",
    ],
    seasons: [
      "equinox spring tides",
      "autumn coastal gales",
      "midwinter thaw rains",
      "summer cloudburst season",
      "dry-season desilting window",
    ],
    frameworks: [
      "coastal defense engineering codes",
      "watershed discharge permits",
      "flood-risk mapping regulations",
      "estuarine habitat protection rules",
    ],
  },
  {
    title: "Municipal Waste and Material Recovery",
    subtopics: [
      "Optical Sorting Calibration",
      "Organics Compost Aeration",
      "Transfer Station Odours",
      "Collection Route Balancing",
      "Glass Cullet Cleaning",
      "Landfill Gas Collection",
      "Hazardous Drop-Off Screening",
      "Baler Hydraulic Maintenance",
    ],
    facilities: [
      "Greenfield transfer depot",
      "Westside sorting hall",
      "Valley View compost pads",
      "Cedar Park eco-drop yard",
      "Hillside landfill gas plant",
      "Northside baling barn",
      "Eastport marine barge slip",
      "Mill Road reuse depot",
    ],
    assets: [
      "near-infrared polymer sorters",
      "eddy-current aluminum separators",
      "drum trommel screens",
      "high-density cardboard balers",
      "biofilter odour scrubbers",
      "leachate collection risers",
      "split-body collection trucks",
      "weighbridge ticketing terminals",
    ],
    challenges: [
      "plastic film wrapping around disc-screen shafts",
      "lithium batteries sparking inside compaction hoppers",
      "wet paper fiber clumping during rainy collection weeks",
      "mixed ceramic shards contaminating clear glass streams",
      "moisture imbalance across winter windrow compost piles",
      "peak yard-waste surges after autumn windstorms",
      "hydraulic hose fatigue on high-cycle horizontal balers",
      "scale-house queue spikes during morning commercial tipping",
    ],
    methods: [
      "bale-purity hand-sort audits",
      "thermal-camera bunker monitoring",
      "compost oxygen-probe logging",
      "route GPS stop-time reviews",
      "leachate chemistry sampling",
      "conveyor belt alignment checks",
      "gas-well vacuum balancing",
      "bin-contamination curbside surveys",
    ],
    teams: [
      "material-recovery floor leads",
      "collection dispatch planners",
      "environmental compliance officers",
      "heavy-plant millwrights",
      "curbside outreach educators",
      "landfill gas technicians",
    ],
    outcomes: [
      "higher market grades for sorted paper and resin bales",
      "fewer conveyor jam shutdowns on morning shifts",
      "steadier methane capture for on-site engine generators",
      "lower neighbourhood odour complaints near compost pads",
      "reduced overtime across holiday collection catch-up days",
      "cleaner glass fines accepted by regional bottle furnaces",
    ],
    seasons: [
      "post-holiday cardboard peak",
      "spring yard-trimming surge",
      "humid summer odour watch",
      "autumn leaf-compost intake",
      "icy alley-collection mornings",
    ],
    frameworks: [
      "extended producer responsibility compacts",
      "regional zero-waste diversion charters",
      "solid-waste facility operating permits",
      "compost maturity certification rules",
    ],
  },
  {
    title: "Bridge and Tunnel Structural Maintenance",
    subtopics: [
      "Expansion Joint Seals",
      "Cable-Stay Anchor Inspections",
      "Tunnel Jet-Fan Overhauls",
      "Deck Waterproofing Membranes",
      "Scour Monitoring Around Piers",
      "Seismic Bearing Retrofits",
      "Steel Truss Repainting",
      "Lighting Control Upgrades",
    ],
    facilities: [
      "Highbridge river crossing",
      "Old Town masonry arch",
      "Cross-Harbour bored tunnel",
      "Granite Gorge suspension span",
      "Westbound viaduct ramps",
      "Ferry Road bascule bridge",
      "Northlink box-girder overpass",
      "Market Street pedestrian deck",
    ],
    assets: [
      "elastomeric bridge bearings",
      "modular strip-seal joints",
      "axial tunnel jet fans",
      "post-tensioned tendon ducts",
      "cathodic deck anode meshes",
      "bascule counterweight trunnions",
      "acoustic strand-break monitors",
      "linear fire-detection cables",
    ],
    challenges: [
      "de-icing brine seeping past worn joint glands",
      "fatigue hairline cracking at welded diaphragm stiffeners",
      "riverbed gravel scouring beside mid-channel piers",
      "soot buildup dimming tunnel wall reflectance",
      "pigeon guano accelerating corrosion on gusset plates",
      "heavy-freight vibration loosening parapet anchor bolts",
      "condensation dripping inside box-girder inspection cells",
      "narrow overnight closure windows limiting curing times",
    ],
    methods: [
      "rope-access hands-on exams",
      "ground-penetrating radar deck scans",
      "multibeam pier-scour sounding",
      "magnetic-particle weld checks",
      "half-cell reinforcement surveys",
      "laser-scanner deflection logs",
      "jet-fan airflow anemometry",
      "core-sample chloride assays",
    ],
    teams: [
      "structural bridge inspectors",
      "tunnel electro-mechanical crews",
      "coatings quality supervisors",
      "underwater diving contractors",
      "traffic-management planners",
      "geotechnical pier specialists",
    ],
    outcomes: [
      "drier concrete pier caps beneath rehabilitated joints",
      "preserved load ratings without weight restrictions",
      "brighter emergency visibility through tunnel portals",
      "earlier detection of coating pinholes near tidal splash zones",
      "quicker reopening after overnight lane-closure work",
      "verified ventilation thrust during fire-drill simulations",
    ],
    seasons: [
      "spring post-salt deck washing",
      "summer coatings painting window",
      "autumn river high-flow checks",
      "winter freeze-thaw monitoring",
      "low-water pier-footing window",
    ],
    frameworks: [
      "national highway bridge inspection codes",
      "road-tunnel fire safety directives",
      "heavy-haul abnormal load rules",
      "heritage masonry preservation guides",
    ],
  },
  {
    title: "District Heating and Cooling Networks",
    subtopics: [
      "Plate Heat-Exchanger Descaling",
      "Pre-Insulated Pipe Surveillance",
      "Thermal Storage Stratification",
      "Chiller Condenser Efficiency",
      "Substation Metering Accuracy",
      "Waste-Heat Recovery Ties",
      "Glycol Loop Chemistry",
      "Seasonal Switchover Sequencing",
    ],
    facilities: [
      "Civic Centre energy plant",
      "Riverside thermal storage tower",
      "Hospital district exchange hub",
      "University loop chiller house",
      "Waterfront seawater heat station",
      "Midtown booster manifold",
      "Harbourside cogeneration hall",
      "Northside biomass boiler bay",
    ],
    assets: [
      "brazed plate heat exchangers",
      "leak-detection alarm wires",
      "centrifugal magnetic chillers",
      "variable-flow circulation pumps",
      "ultrasonic thermal energy meters",
      "insulated steel expansion loops",
      "deaeration vacuum skids",
      "condensing flue-gas economizers",
    ],
    challenges: [
      "high return-water temperatures lowering condensing gains",
      "groundwater intrusion around foam-insulated pipe sleeves",
      "scaling deposits narrowing secondary customer plates",
      "thermal stratification mixing inside buffer tanks",
      "valve hunting in older apartment heat-interface units",
      "biofouling inside harbour-water intake heat exchangers",
      "differential pressure swings during morning warm-up ramps",
      "meter pulse drift on aging mechanical flow impellers",
    ],
    methods: [
      "drone infrared trench flyovers",
      "loop-wire impedance sweeps",
      "chemical passivation dosing",
      "return-temperature customer audits",
      "vibration analysis on chiller shafts",
      "ultrasonic clamp-on flow checks",
      "boiler combustion flue tuning",
      "pressure-drop balancing walks",
    ],
    teams: [
      "thermal plant operators",
      "pipe-network integrity engineers",
      "building-interface technicians",
      "water-treatment chemists",
      "energy-dispatch modelers",
      "district-metering auditors",
    ],
    outcomes: [
      "lower return-water temperatures across residential loops",
      "faster pinpointing of wet insulation sections before rupture",
      "higher coefficient of performance on waterfront heat pumps",
      "steadier morning delivery pressure across tall towers",
      "longer operating intervals between condenser brush cleanings",
      "fairer thermal billing reconciliation for anchor campuses",
    ],
    seasons: [
      "autumn heating ramp-up",
      "midwinter cold snap",
      "shoulder-season dual load",
      "humid midsummer cooling peak",
      "spring boiler-overhaul window",
    ],
    frameworks: [
      "district energy metering regulations",
      "municipal building decarbonization charters",
      "pressure-vessel statutory inspection codes",
      "clean-air boiler emission permits",
    ],
  },
  {
    title: "Civic Libraries and Public Archives",
    subtopics: [
      "Vault Humidity Stabilization",
      "Rare Map Digitization",
      "Automated Book-Return Sorters",
      "Branch HVAC Zoning",
      "Microfilm Cold-Storage Care",
      "Public Wi-Fi Backbone Refresh",
      "Reading-Room Acoustic Baffles",
      "Disaster Salvage Preparedness",
    ],
    facilities: [
      "Central Civic Reference Hall",
      "Harbourside Municipal Archive",
      "Oakridge Neighbourhood Branch",
      "Westfield Conservation Studio",
      "Map and Folio Depository",
      "Southgate Community Media Lab",
      "Hillside Heritage Reading Room",
      "Eastside Book Distribution Hub",
    ],
    assets: [
      "desiccant climate-control units",
      "overhead planetary book scanners",
      "radio-frequency return chutes",
      "compact mobile shelving carriages",
      "archival acid-free solander boxes",
      "ultraviolet-filtered glazing films",
      "anoxic pest-treatment chambers",
      "backup fiber-optic switches",
    ],
    challenges: [
      "seasonal humidity swings stressing vellum bindings",
      "radio-frequency tag detuning inside foil-stamped covers",
      "sunlight fading along south-facing periodical stacks",
      "dust infiltration during adjacent street resurfacing",
      "sorting-bin jams when oversized art folios arrive",
      "quiet-zone noise bleed near children story areas",
      "obsolete tape drives holding historic council audio",
      "shelf-load deflection along legacy mezzanine joists",
    ],
    methods: [
      "continuous hygrothermograph logging",
      "color-target scanner calibration",
      "box-by-box condition surveys",
      "barcode-to-RFID inventory sweeps",
      "airborne particulate counts",
      "structural floor-load checks",
      "checksum verification on master images",
      "wet-book freeze-dry tabletop drills",
    ],
    teams: [
      "paper conservation specialists",
      "digital preservation archivists",
      "branch facilities stewards",
      "collection logistics drivers",
      "reference cataloguing staff",
      "network systems administrators",
    ],
    outcomes: [
      "tighter humidity bands inside rare-document vaults",
      "faster inter-branch hold fulfillment across the city",
      "crisper high-resolution scans for public map portals",
      "quieter study tables during exam-season afternoons",
      "verified offline backups for municipal land ledgers",
      "lower mechanical wear on automated return conveyors",
    ],
    seasons: [
      "spring exam study rush",
      "humid August vault watch",
      "autumn back-to-school surge",
      "winter heating dryness",
      "annual heritage open-house week",
    ],
    frameworks: [
      "archival preservation climate standards",
      "public records retention statutes",
      "open-access digitization guidelines",
      "barrier-free civic building codes",
    ],
  },
  {
    title: "Port Logistics and Freight Channels",
    subtopics: [
      "Quay Crane Structural Checks",
      "Channel Maintenance Dredging",
      "Shore-Power Plug Commissioning",
      "Gate Appointment Sequencing",
      "Reefer Rack Power Telemetry",
      "Breakbulk Laydown Grading",
      "Tugboat Berth Fendering",
      "Harbour Radar Calibration",
    ],
    facilities: [
      "Deepwater Container Berth",
      "West Basin Breakbulk Wharf",
      "Outer Channel Turning Basin",
      "Intermodal Rail Transfer Apron",
      "East Quay Reefer Compound",
      "Pilotage Operations Watchtower",
      "Bulk Grain Silo Jetty",
      "Harbour Gate Inspection Plaza",
    ],
    assets: [
      "ship-to-shore gantry cranes",
      "rubber-tyred yard gantries",
      "high-voltage shore-power vaults",
      "optical character gate portals",
      "pneumatic quay-wall fenders",
      "submersible channel tide beacons",
      "reefer-container monitoring racks",
      "automated mooring vacuum pads",
    ],
    challenges: [
      "silted shoals narrowing deep-draft approach margins",
      "gate truck queuing after bunched vessel arrivals",
      "crane-rail settlement along reclaimed fill berths",
      "salt-mist oxidation inside outdoor shore-power plugs",
      "high crosswinds pausing empty-container stack moves",
      "chassis imbalance across regional drayage pools",
      "reefer compressor alarms during warm calm nights",
      "radio dead zones behind dense container tiers",
    ],
    methods: [
      "hydrographic channel soundings",
      "wire-rope magnetic crane scans",
      "gate-turn-time queue audits",
      "shore-power harmonic sync tests",
      "concrete pile underwater surveys",
      "fender compression load checks",
      "yard-slot rehandle analytics",
      "AIS vessel-traffic playback reviews",
    ],
    teams: [
      "marine operations pilots",
      "terminal crane mechanics",
      "berth-window schedulers",
      "harbour hydrographers",
      "drayage gate supervisors",
      "port environmental monitors",
    ],
    outcomes: [
      "shorter drayage turn times through automated gates",
      "higher vessel plug-in rates at shore-power berths",
      "steadier navigable depth across outer bar approaches",
      "fewer yard rehandles during peak import discharges",
      "improved cold-chain uptime across reefer plug racks",
      "safer tugboat push-offs along freshly fendered quays",
    ],
    seasons: [
      "autumn retail import peak",
      "winter fog visibility watch",
      "spring river-silt runoff",
      "summer agricultural export push",
      "annual crane-overhaul window",
    ],
    frameworks: [
      "maritime security port codes",
      "harbour dredging disposal permits",
      "shore-power clean-air accords",
      "international dangerous-goods rules",
    ],
  },
  {
    title: "Urban Forestry and Parks Stewardship",
    subtopics: [
      "Street-Tree Canopy Audits",
      "Soil-Cell Root Volume Retrofits",
      "Emerald-Borer Pest Trapping",
      "Sports-Turf Drainage Aeration",
      "Trail Slope Stabilization",
      "Meadow Pollinator Seeding",
      "Irrigation Smart-Valve Tuning",
      "Storm-Windfall Debris Clearance",
    ],
    facilities: [
      "Botanic Arboretum Nursery",
      "Riverwalk Linear Greenway",
      "Oakmount Regional Park",
      "Westshore Coastal Bluff Trail",
      "Meadowvale Athletic Commons",
      "Cedar Creek Wetland Boardwalk",
      "Central Boulevard Tree Pit",
      "Eastside Community Orchard",
    ],
    assets: [
      "structural soil-cell crates",
      "weather-linked drip manifolds",
      "wood-chipper mulch trailers",
      "elevated timber boardwalk spans",
      "pheromone pest-monitoring traps",
      "composted biochar topdressing",
      "aerial bucket pruning trucks",
      "solar trail-counter bollards",
    ],
    challenges: [
      "compacted sidewalk subbase choking mature roots",
      "winter de-icing spray scorching boulevard evergreens",
      "prolonged mid-summer drought stressing young saplings",
      "invasive knotweed encroaching along riparian banks",
      "foot-traffic erosion widening steep bluff switchbacks",
      "windthrow hazards among shallow-rooted poplars",
      "leaking valve boxes wasting overnight turf irrigation",
      "fungal leaf blight spreading after damp spring weeks",
    ],
    methods: [
      "sonic tomograph trunk scans",
      "soil-moisture probe profiling",
      "canopy-cover aerial mapping",
      "arborist climbing crown checks",
      "botanical quadrat flora counts",
      "irrigation catch-can audits",
      "trail-tread grade surveys",
      "nursery root-ball inspections",
    ],
    teams: [
      "certified municipal arborists",
      "ecological restoration crews",
      "horticultural nursery growers",
      "parks irrigation technicians",
      "trail carpentry stewards",
      "volunteer watershed groups",
    ],
    outcomes: [
      "higher first-year survival for newly planted street trees",
      "cooler summer pavement shade along transit corridors",
      "reduced municipal water draw on athletic fields",
      "safer overhanging limbs above neighborhood footpaths",
      "richer native wildflower cover along creek buffers",
      "faster trail reopening after severe autumn windstorms",
    ],
    seasons: [
      "spring bare-root planting window",
      "midsummer watering restriction",
      "autumn structural pruning pass",
      "winter ice-damage clearance",
      "late-spring meadow mowing pause",
    ],
    frameworks: [
      "urban canopy equity master plans",
      "integrated pest-management policies",
      "riparian buffer setback bylaws",
      "water-conservation irrigation rules",
    ],
  },
  {
    title: "Emergency Dispatch and Communications",
    subtopics: [
      "Trunked Radio Repeater Coverage",
      "Backup Power Transfer Drills",
      "Computer-Aided Dispatch Failover",
      "Siren Warning Array Checks",
      "Mobile Command Van Readiness",
      "Fiber Ring Route Diversity",
      "Caller Location Precision",
      "Inter-Agency Talkgroup Bridges",
    ],
    facilities: [
      "Central Dispatch Operations Floor",
      "Lookout Peak Radio Tower",
      "Harbourside Backup Call Center",
      "Northridge Microwave Relay",
      "Eastside Fire Training Ground",
      "Civic Bunker Continuity Suite",
      "Valley Floor Repeater Shelter",
      "Regional Mobile Command Garage",
    ],
    assets: [
      "dual-band digital repeaters",
      "uninterruptible power inverters",
      "dispatch console headsets",
      "satellite backhaul dishes",
      "omnidirectional warning sirens",
      "rugged vehicle data terminals",
      "battery-backed tower beacons",
      "encrypted talkgroup gateways",
    ],
    challenges: [
      "indoor radio shadowing inside concrete parking basements",
      "high call concurrency during regional storm outages",
      "tower-ice loading detuning high-elevation antennas",
      "fiber duct cuts near arterial utility excavations",
      "firmware skew across multi-agency portable handsets",
      "battery runtime fade inside remote hilltop shelters",
      "caller-location drift along steep canyon roadways",
      "shift-handover congestion during multi-alarm events",
    ],
    methods: [
      "drive-test signal-strength sweeps",
      "cold-transfer generator switch tests",
      "failover tabletop call drills",
      "antenna return-loss measurements",
      "console audio-quality checks",
      "satellite-link latency trials",
      "handset encryption re-keying",
      "after-action timeline reviews",
    ],
    teams: [
      "radio-frequency network engineers",
      "public-safety dispatch supervisors",
      "continuity systems analysts",
      "field vehicle installers",
      "emergency management liaisons",
      "telecom fiber crews",
    ],
    outcomes: [
      "clearer portable coverage inside subterranean garages",
      "seamless seat cutover during backup-center exercises",
      "quicker unit assignment across shared boundary zones",
      "verified backup power autonomy at remote hilltop relays",
      "cleaner voice bridging between fire and utility crews",
      "resilient caller routing when primary trunks degrade",
    ],
    seasons: [
      "winter storm surge readiness",
      "summer wildfire smoke watch",
      "spring flood coordination drills",
      "major civic festival coverage",
      "autumn tower-icing checks",
    ],
    frameworks: [
      "public-safety radio spectrum rules",
      "emergency call-answering benchmarks",
      "continuity-of-operations directives",
      "inter-municipal mutual-aid pacts",
    ],
  },
  {
    title: "Capital Budgeting and Procurement Oversight",
    subtopics: [
      "Multi-Year Cashflow Phasing",
      "Change-Order Governance",
      "Bid Specification Clarity",
      "Supply-Chain Lead-Time Buffers",
      "Lifecycle Cost Benchmarking",
      "Contractor Warranty Tracking",
      "Grant Claim Reconciliation",
      "Post-Completion Value Reviews",
    ],
    facilities: [
      "Civic Treasury Review Suite",
      "Central Procurement Registry",
      "Capital Works Program Office",
      "Public Works Estimating Desk",
      "Regional Audit Archive",
      "Infrastructure Grant Portal",
      "Asset Lifecycle Analytics Unit",
      "Contract Compliance Boardroom",
    ],
    assets: [
      "cost-escalation indices",
      "milestone payment ledgers",
      "surety performance bonds",
      "unit-price tender schedules",
      "commissioning punchlists",
      "grant reimbursement vouchers",
      "asset-register valuation files",
      "independent quantity estimates",
    ],
    challenges: [
      "specialized switchgear lead times stretching past schedules",
      "unforeseen buried utilities triggering field change orders",
      "thin bidder pools on niche marine-concrete packages",
      "cost variance between preliminary and detailed design",
      "overlapping utility permits delaying site mobilization",
      "warranty defects surfacing late in defects-liability periods",
      "seasonal paving windows compressing contractor availability",
      "incomplete as-built drawings slowing final closeout",
    ],
    methods: [
      "independent cost-estimate checks",
      "stage-gate design freezes",
      "market-sounding vendor briefings",
      "earned-value schedule reviews",
      "open-book change-order audits",
      "early-works utility potholing",
      "pre-expiry warranty walkdowns",
      "post-occupancy benefit reviews",
    ],
    teams: [
      "capital program directors",
      "senior quantity surveyors",
      "procurement legal counsel",
      "treasury cashflow analysts",
      "project controls schedulers",
      "internal audit examiners",
    ],
    outcomes: [
      "tighter alignment between tendered and final project costs",
      "earlier procurement of long-lead electrical assemblies",
      "broader contractor competition on bundled civil packages",
      "cleaner audit trails for intergovernmental capital grants",
      "fewer schedule slips caused by late utility relocations",
      "stronger capture of warranty remedies before handback",
    ],
    seasons: [
      "spring tender-release cycle",
      "midyear budget-rebalance review",
      "autumn capital-plan hearings",
      "year-end accrual closeout",
      "winter pre-construction staging",
    ],
    frameworks: [
      "public procurement transparency bylaws",
      "municipal capital borrowing rules",
      "intergovernmental grant audit guides",
      "lifecycle asset-accounting standards",
    ],
  },
];

const CHAPTERS_ZH: readonly ChapterLexicon[] = [
  {
    title: "城市供水与净水处理管网",
    subtopics: [
      "水源取水格栅清污",
      "沉淀池水力流态优化",
      "超滤膜反冲洗周期",
      "分区供水压力调控",
      "蓄水池阀门遥测巡检",
      "管网余氯均衡控制",
      "主干供水管道修复",
      "入户支管材质更新",
    ],
    facilities: [
      "赤杨岭净水厂",
      "磨坊溪取水泵站",
      "西门加压廊道",
      "橡谷高位蓄水池",
      "林登溪增压泵房",
      "布兰普顿滤池大厅",
      "高田重力输水干线",
      "红石调节水箱",
    ],
    assets: [
      "蝶形检修隔离阀",
      "变频原水提升泵",
      "超滤膜组件撬块",
      "在线浊度监测探头",
      "球墨铸铁主干管",
      "阴极保护整流柜",
      "分区减压阀井",
      "水锤消除囊罐",
    ],
    challenges: [
      "秋季落叶在原水拦污栅前持续堆积",
      "夜间水池补水阶段引发局部水压波动",
      "老旧铸铁弯头内壁结垢导致通流下降",
      "高山融雪期来水浊度短时抬升",
      "黏土地基冻胀对埋地管槽产生附加应力",
      "深井阀室内无线遥测信号偶发中断",
      "郊区枝状管网末端出现余氯衰减",
      "高矿化度地下水侵蚀法兰紧固螺栓",
    ],
    methods: [
      "声学相关漏损普查",
      "夜间最小流量阶梯测试",
      "腐蚀挂片周期监测",
      "示踪剂停留时间校核",
      "超声波管壁测厚扫描",
      "单向高速冲管作业",
      "混凝剂烧杯试验微调",
      "管道内窥机器人巡检",
    ],
    teams: [
      "水力运行工程师",
      "夜间查漏抢修班组",
      "水质化验分析员",
      "遥测自控技术员",
      "市政沟槽施工督导",
      "净水工艺自动化专员",
    ],
    outcomes: [
      "高地居民片区供水压力更趋平稳",
      "计划性检修停水隔离时长明显缩短",
      "夜间突发爆管应急出勤频次下降",
      "暴雨期间滤后水浊度保持稳定达标",
      "膜组件化学清洗间隔得到稳步延长",
      "分区计量与结算水量的产销差持续收窄",
    ],
    seasons: ["春季融雪期", "盛夏枯水阶段", "秋季落叶高峰", "严冬冰冻时段", "初夏强降雨期"],
    frameworks: [
      "城镇饮用水卫生标准",
      "流域取水许可协作规程",
      "市政基础设施资产审计规范",
      "供水安全保障计划复核指引",
    ],
  },
  {
    title: "城市公共交通与轨道走廊",
    subtopics: [
      "牵引变电所运维",
      "道岔融雪加热排查",
      "站台盲道防滑更新",
      "轨旁信号线缆整治",
      "转向架架修排程",
      "快速公交路面加固",
      "车辆段停放调车组织",
      "换乘大厅客流疏导",
    ],
    facilities: [
      "河湾轨道车辆段",
      "中心高架换乘枢纽",
      "东区快速公交总站",
      "海滨轻轨环线站",
      "北门牵引供电场",
      "草溪检车整备库",
      "南沃克隧道洞口",
      "山脊折返存车线",
    ],
    assets: [
      "接触网恒张力补偿器",
      "计轴区段检测设备",
      "电液转辙机装置",
      "不落轮镟床检修位",
      "站台屏蔽门驱动机构",
      "再生制动逆变回馈柜",
      "铰接式纯电动公交车",
      "轨旁应答器信标",
    ],
    challenges: [
      "小半径曲线段钢轨波磨加剧运行噪声",
      "雨夹雪夜间受电弓碳滑板磨耗偏快",
      "主干道交通导改诱发公交车距串车",
      "低洼排水涵洞附近道砟板结积水",
      "早晚高峰车门夹物重试拖慢停站节奏",
      "露天钢桥段无缝线路夏季热胀爬行",
      "潮湿轨旁设备箱内继电器接点漂移",
      "地下站台制动闸瓦粉尘附着较快",
    ],
    methods: [
      "综合轨检车几何扫描",
      "钢轨涡流探伤复核",
      "接触网红外热像夜巡",
      "夜间天窗点施工核验",
      "站台停站时长视频抽测",
      "轴箱轴承振动趋势分析",
      "曲线轨侧涂油器标定",
      "紧急制动距离实车校验",
    ],
    teams: [
      "工务轨道维保班组",
      "信号安全保障工程师",
      "车辆检修排班计划员",
      "行车调度指挥专员",
      "车站客运值守督导",
      "接触网高空作业技师",
    ],
    outcomes: [
      "干线通勤时段行车间隔更加均匀",
      "早高峰前临时扣车下线情况减少",
      "临近居住区路段轮轨噪声有所降低",
      "周末封锁施工窗口故障处置更紧凑",
      "大型换乘站厅候车排队秩序改善",
      "平峰惰行工况下牵引网损稳步回落",
    ],
    seasons: [
      "秋季湿滑落叶期",
      "严冬晨间霜冻时段",
      "盛夏高温暴晒午后",
      "节假日商业客流高峰",
      "春季线路捣固整修期",
    ],
    frameworks: [
      "城市轨道交通运营安全规程",
      "无障碍公交乘降设施指引",
      "区域时刻表准点率考核办法",
      "轨道交通沿线噪声防治规范",
    ],
  },
  {
    title: "电网韧性与变电站运维",
    subtopics: [
      "开关柜燃弧防护",
      "馈线重合闸配合整定",
      "变压器绝缘油诊断",
      "地下电缆沟热容管控",
      "站用直流蓄电池核容",
      "输电廊道树障清理",
      "谐波滤波装置投运",
      "黑启动应急演练",
    ],
    facilities: [
      "铁木主变电站",
      "灯塔山开关站",
      "银溪馈线电缆井",
      "采石路无功补偿场",
      "松林配电环网柜",
      "西岸电缆终端塔",
      "榆林主变间隔区",
      "十字路口电网调度室",
    ],
    assets: [
      "真空断路器手车",
      "有载分接开关机构",
      "交联聚乙烯电力电缆",
      "套管局部放电传感器",
      "微机距离保护装置",
      "柱上自动分段重合器",
      "站用高频直流充电屏",
      "气体绝缘封闭母线室",
    ],
    challenges: [
      "老旧油纸绝缘电缆接头受潮风险上升",
      "郊区辐射状馈线晚高峰取暖负荷陡增",
      "大风天气沿线树枝刮碰农村架空分支",
      "海风盐雾在沿海瓷绝缘子表面引发闪络",
      "工业片区大型焊机群带来谐波畸变",
      "热浪期间主变冷却风机轴承温升偏高",
      "鸟类筑巢造成柱上变压器引线短路",
      "早期微机保护屏固件版本维护分散",
    ],
    methods: [
      "变压器油色谱溶解气体分析",
      "紫外电晕成像巡视",
      "电缆行波时域反射测距",
      "重载时段红外测温特巡",
      "继电保护继保仪注入校验",
      "激光雷达通道树障测绘",
      "接地网导通与阻抗实测",
      "绕组频率响应特性比对",
    ],
    teams: [
      "高压继电保护工程师",
      "带电作业配电班组",
      "电网运行值班调度员",
      "电缆终端制作技师",
      "变电站验收调试团队",
      "配网可靠性规划分析师",
    ],
    outcomes: [
      "强风雷暴期间受影响停电范围缩小",
      "故障馈线自动隔离与转供响应提速",
      "主力变压器绝缘寿命预期稳步延长",
      "轻工业分支线路末端电压合格率提升",
      "计划检修倒闸操作安全边界更清晰",
      "地下电缆中间接头温度状态全程可控",
    ],
    seasons: [
      "盛夏持续高温期",
      "冬季冻雨覆冰预警期",
      "春季强对流雷暴期",
      "冬季晚高峰取暖季",
      "秋季廊道特巡窗口",
    ],
    frameworks: [
      "电力系统安全稳定导则",
      "高压电气倒闸挂牌规程",
      "输配电通道清障管理办法",
      "分布式电源并网技术规定",
    ],
  },
  {
    title: "海岸防洪与城市雨水排涝",
    subtopics: [
      "潮汐拍门铰链养护",
      "箱涵拦污栅清掏",
      "调蓄滞洪池清淤",
      "海堤护脚块石补强",
      "透水铺装示范路段",
      "排口止回阀密封校验",
      "排涝泵站备用柴油机",
      "洪泛区水位计标定",
    ],
    facilities: [
      "盐沼防潮挡水闸",
      "下码头雨水总排口",
      "溪畔生态滞洪草坪",
      "砾石角护岸石堤",
      "港务路雨水集水井",
      "湿地分洪闸站群",
      "航道观景防洪堤段",
      "低潮截流雨水廊道",
    ],
    assets: [
      "阿基米德螺旋提升泵",
      "不锈钢防倒灌拍门",
      "自动回转机械格栅机",
      "护脚抛石防冲垫层",
      "超声波堰顶水位计",
      "钢筋混凝土雨水箱涵",
      "移动式应急抽排汇管",
      "钢板桩防渗截水墙",
    ],
    challenges: [
      "泥沙淤积逐步侵占湿井有效调蓄库容",
      "天文大潮顶托致使重力自流排口闭锁",
      "漂浮枯枝卡滞机械格栅传动链条",
      "堤坡动物洞穴削弱土质防洪堤稳定性",
      "冻融循环造成老旧混凝土翼墙表层剥落",
      "餐饮商户油脂凝结缩窄支管过水断面",
      "海水盐蚀加快闸门启闭丝杆锈损",
      "短时强降雨超出老城合流制管网负荷",
    ],
    methods: [
      "滞洪池水下地形测深",
      "声呐箱涵淤积断面扫描",
      "堤身孔隙水压计观测",
      "备用柴油机带载试运行",
      "流域水文水动力模型复核",
      "雨污混接示踪剂排查",
      "高压水射流联合吸污清淤",
      "海堤砌石勾缝逐段踏勘",
    ],
    teams: [
      "海岸水文防洪工程师",
      "排水管网疏通车队",
      "堤防日常巡查守护员",
      "排涝泵站机电技师",
      "内涝模拟分析专员",
      "防汛抢险物资调配组",
    ],
    outcomes: [
      "低洼下穿立交桥积水退水速度加快",
      "天文大潮窗口防潮闸门闭合严密可靠",
      "排入河口航道的泥沙携带量减少",
      "强降雨峰值期间水泵气蚀风险降低",
      "临港仓储片区防汛预警提前量增加",
      "迎浪岬角海堤基础护脚保持稳固",
    ],
    seasons: [
      "春秋分天文大潮期",
      "秋季沿海风暴潮季",
      "隆冬融雪降雨时段",
      "夏季短时局地暴雨期",
      "枯水期清淤整修窗口",
    ],
    frameworks: [
      "海堤防潮工程设计规范",
      "流域雨水排放许可制度",
      "城市内涝风险图编制办法",
      "河口湿地生态保护条例",
    ],
  },
  {
    title: "城市固废收运与资源回收",
    subtopics: [
      "光学分选设备标定",
      "有机堆肥曝气调控",
      "中转站除臭系统维护",
      "收运线路负载均衡",
      "碎玻璃清洗提纯",
      "填埋场沼气抽采",
      "有害垃圾站点筛查",
      "液压打包机养护",
    ],
    facilities: [
      "绿田固废压缩中转站",
      "西区可回收物分拣大厅",
      "谷景有机堆肥发酵坪",
      "雪松公园环保投放点",
      "山坡填埋气发电厂",
      "北区纸板打包车间",
      "东港水运驳船装卸位",
      "磨坊路旧物循环中心",
    ],
    assets: [
      "近红外塑料光学分选机",
      "涡电流铝材分离器",
      "滚筒式多级筛分机",
      "高密度废纸卧式打包机",
      "生物滤池除臭洗涤塔",
      "渗滤液收集导排立管",
      "双仓分类压缩收运车",
      "无人值守地磅称重终端",
    ],
    challenges: [
      "软质塑料薄膜缠绕圆盘筛主轴",
      "混入压缩料斗的废旧锂电池引发冒烟",
      "雨季收运废纸含水率高易成团粘连",
      "陶瓷碎渣混入白料碎玻璃影响回炉品级",
      "冬季露天条垛堆肥水分与温度失衡",
      "大风过后园林枯枝清运量短期激增",
      "高频运行打包机液压软管疲劳渗油",
      "清晨商业卸料集中导致地磅排队积压",
    ],
    methods: [
      "成品打包块人工抽检纯度",
      "料仓红外热成像连续监控",
      "堆肥氧含量探针巡回记录",
      "收运车辆轨迹停靠时长复核",
      "渗滤液水质季度化验分析",
      "皮带输送机跑偏校准检查",
      "抽气竖井负压均衡调节",
      "社区投放桶混投率入户抽查",
    ],
    teams: [
      "分拣车间现场主管",
      "环卫收运调度计划员",
      "环保合规巡检专员",
      "大型分选机修技师",
      "社区分类宣导团队",
      "填埋气发电运行班组",
    ],
    outcomes: [
      "再生纸板与塑料打包件市场品级提高",
      "早班皮带卡料非计划停机次数下降",
      "填埋气发电内燃机气源供应更稳定",
      "堆肥片区周边居民异味投诉显著减少",
      "节假日补收期间班组加班压力缓解",
      "高纯度玻璃细料顺利对接区域玻瓶厂",
    ],
    seasons: [
      "节后纸箱集中回收期",
      "春季园林修剪清运季",
      "盛夏闷热除臭防控期",
      "秋季落叶入堆高峰",
      "冬季结冰背街收运晨间",
    ],
    frameworks: [
      "生产者责任延伸协作机制",
      "区域无废城市减量行动纲要",
      "固废处置设施排污许可规范",
      "有机堆肥腐熟度检验标准",
    ],
  },
  {
    title: "桥梁与隧道结构养护",
    subtopics: [
      "伸缩缝止水带更换",
      "斜拉索锚具专项检查",
      "隧道射流风机大修",
      "桥面防水卷材翻新",
      "水中桥墩冲刷监测",
      "抗震支座更换改造",
      "钢桁梁防腐重涂",
      "隧道调光照明升级",
    ],
    facilities: [
      "高桥跨江主通道",
      "老城石砌拱桥",
      "跨港盾构公路隧道",
      "花岗峡谷悬索桥",
      "西向高架互通匝道",
      "渡口路开启式活动桥",
      "北联箱梁跨线桥",
      "集市街人行天桥",
    ],
    assets: [
      "板式橡胶抗震支座",
      "模数式桥梁伸缩缝",
      "轴流式隧道射流风机",
      "预应力钢束波纹管",
      "桥面外加电流阴极网",
      "活动桥配重耳轴总成",
      "拉索断丝声发射监测仪",
      "隧道线性感温火灾光缆",
    ],
    challenges: [
      "冬季融雪盐水沿老化伸缩缝渗入盖梁",
      "钢箱梁横隔板焊缝处出现疲劳微裂纹",
      "汛期河床砾石冲刷危及主航道桥墩基础",
      "汽车尾气烟尘附着降低隧道侧壁反光率",
      "鸟粪积聚加速钢桁节点板涂层蚀损",
      "重载货车振动导致防撞护栏锚栓松动",
      "箱梁内部检修通道昼夜温差结露滴水",
      "夜间封道养护窗口紧凑制约树脂固化",
    ],
    methods: [
      "高空绳索近距离人工查验",
      "桥面探地雷达隐蔽病害扫描",
      "多波束水下桥墩冲刷测绘",
      "钢结构焊缝磁粉无损检测",
      "钢筋锈蚀半电池电位普查",
      "三维激光扫描挠度比对",
      "射流风机风速风量实测",
      "混凝土钻芯氯离子含量化验",
    ],
    teams: [
      "桥梁结构检测工程师",
      "隧道机电维保班组",
      "防腐涂装质量督导",
      "水下工程潜水检测队",
      "夜间交通导改计划组",
      "岩土桥基监测专员",
    ],
    outcomes: [
      "伸缩缝更新后下部墩台盖梁保持干燥",
      "主通道维持设计荷载等级无需限重",
      "隧道洞口过渡段应急照明视野更清晰",
      "浪溅区涂层针孔锈蚀实现早发现早修补",
      "夜间封道施工后清晨放行衔接更顺畅",
      "防灾演练中隧道纵向排烟推力达标",
    ],
    seasons: [
      "春季除盐后桥面冲洗期",
      "夏季钢梁涂装施工窗口",
      "秋季高水位桥墩复测期",
      "冬季冻融裂缝巡查季",
      "枯水期承台露顶查验窗口",
    ],
    frameworks: [
      "公路桥梁定期检查技术规范",
      "公路隧道消防排烟安全准则",
      "大件超限运输过桥审核规程",
      "历史砌体桥梁修缮保护导则",
    ],
  },
  {
    title: "区域集中供热与供冷管网",
    subtopics: [
      "板式换热器除垢清洗",
      "预制保温管网在线监测",
      "蓄热罐温度分层管理",
      "离心冷水机组能效调优",
      "换热站热计量校准",
      "工业余热并网接口",
      "乙二醇循环液水质维护",
      "换季冷热切换编排",
    ],
    facilities: [
      "市民中心能源站",
      "河滨蓄热缓冲塔",
      "医疗片区集中换热站",
      "大学城区域供冷机房",
      "滨海海水源热泵站",
      "中城循环加压分配室",
      "港湾热电联产机房",
      "北区生物质锅炉房",
    ],
    assets: [
      "钎焊板式换热机组",
      "保温管渗漏报警铜线",
      "磁悬浮离心冷水机组",
      "变频变流量循环水泵",
      "超声波热量计量表",
      "预制聚氨酯直埋补偿弯",
      "真空定压除气撬块",
      "烟气冷凝余热回收器",
    ],
    challenges: [
      "二次网回水温度偏高压缩冷凝余热收益",
      "高地下水位侵蚀老化保温管接头套袖",
      "水垢沉积缩窄用户侧换热板片流道",
      "高峰充放热扰动破坏缓冲水罐温跃层",
      "老旧住宅热力入口调节阀频繁震荡",
      "海水取水换热板片夏季生物附着偏快",
      "清晨升温爬坡期间干网压差剧烈摆动",
      "老式机械叶轮流量计长期运行脉冲漂移",
    ],
    methods: [
      "无人机红外热像管沟航测",
      "渗漏监测环路阻抗扫频",
      "循环水阻垢缓蚀药剂投加",
      "大用户回水温度逐户诊断",
      "冷水机组主轴振动频谱检查",
      "外夹式超声流量对比校验",
      "锅炉烟气氧量燃烧精细整定",
      "站间水力压降平衡巡测",
    ],
    teams: [
      "集中能源站运行班组",
      "热力管网完整性工程师",
      "楼宇热力入口调试技师",
      "循环水处理化验专员",
      "负荷预测调度建模员",
      "区域热计量审核专员",
    ],
    outcomes: [
      "居民区二次网平均回水温度明显下降",
      "管网保温层受潮隐患可在破损前精准定位",
      "滨海热泵机组季节能效比稳步提升",
      "高层建筑晨间供暖启停压力更为平顺",
      "冷凝器在线通炮清洗周期得以延长",
      "重点园区冷热计量结算核对更加透明",
    ],
    seasons: [
      "秋季供暖启炉升温期",
      "隆冬强寒潮保供时段",
      "春秋过渡季冷热并存期",
      "盛夏湿热供冷满载期",
      "春季锅炉停炉检修窗口",
    ],
    frameworks: [
      "区域供热计量检定管理办法",
      "城市建筑低碳用能行动方案",
      "承压锅炉与压力容器检验规程",
      "锅炉烟气达标排放许可标准",
    ],
  },
  {
    title: "公共图书馆与市政档案馆",
    subtopics: [
      "特藏库房恒湿稳控",
      "古旧舆图高清数字化",
      "自动还书分拣机维护",
      "分馆空调分区温控",
      "缩微胶片冷库养护",
      "公共无线骨干网升级",
      "阅览区声学吸音改造",
      "档案水渍抢救应急演练",
    ],
    facilities: [
      "市中心参考总馆",
      "海港市政档案总库",
      "橡岭社区分馆",
      "西田古籍修复工作室",
      "舆图与大开本典藏库",
      "南门公众数字媒体室",
      "山坡地方文献阅览厅",
      "东区图书物流分拨点",
    ],
    assets: [
      "转轮除湿恒温恒湿机组",
      "高拍式无接触古籍扫描仪",
      "射频自动还书分拣滑道",
      "电动密集书架移动底座",
      "无酸棉纸档案装具盒",
      "防紫外线阅览窗贴膜",
      "低氧生物防虫处理舱",
      "双冗余光纤接入交换机",
    ],
    challenges: [
      "换季空气湿度波动威胁羊皮纸装帧书脊",
      "烫金封面干扰射频图书标签识别灵敏度",
      "南向期刊架午后日照直射加速纸张泛黄",
      "周边道路翻修带来细微粉尘渗入书库",
      "超大开本画册投入还书口诱发滑道卡滞",
      "少儿故事角与安静自习区之间声学串扰",
      "早期磁带机老化危及历史议会音频转录",
      "老馆夹层钢木楼板密集排架承重偏紧",
    ],
    methods: [
      "温湿度记录仪连续曲线核查",
      "色卡标板扫描仪色彩校准",
      "逐盒文献保存状况普查",
      "条码与射频馆藏盘点对账",
      "库房空气悬浮颗粒采样",
      "书库楼面荷载结构复核",
      "母版数字影像校验和批验",
      "湿损文献冷冻干燥桌面演练",
    ],
    teams: [
      "纸质文献修复保护师",
      "数字长期保存档案员",
      "分馆场馆运维管理员",
      "馆际通借物流司机组",
      "参考咨询编目馆员",
      "馆网信息系统运维员",
    ],
    outcomes: [
      "珍贵特藏库房相对湿度波动显著收窄",
      "全市分馆间通借预约周转更为迅速",
      "公众在线地图平台高清影像层次更清晰",
      "考季午后自习阅览区环境更为安静",
      "市政地籍老账本异地离线备份核验无误",
      "自动还书传送皮带机械磨损明显减轻",
    ],
    seasons: [
      "春季考试备考高峰",
      "八月高湿库房防霉期",
      "秋季开学借阅潮",
      "冬季供暖干燥补湿期",
      "年度文化遗产开放周",
    ],
    frameworks: [
      "档案馆库房温湿度控制标准",
      "公共档案保管期限法定目录",
      "公共文化数字资源开放指南",
      "无障碍公共场馆建设规范",
    ],
  },
  {
    title: "港口物流与货运航道",
    subtopics: [
      "岸桥金属结构探伤",
      "进港航道维护性疏浚",
      "船舶高压岸电接驳调试",
      "集卡闸口预约错峰",
      "冷藏箱支架供电遥测",
      "件杂货堆场地基整平",
      "拖轮靠泊护舷更新",
      "港区导航雷达标定",
    ],
    facilities: [
      "深水集装箱主泊位",
      "西港池件杂货码头",
      "外航道回旋水域",
      "海铁联运装卸作业坪",
      "东码头冷藏箱堆场",
      "引航运行指挥塔台",
      "散粮筒仓专用栈桥",
      "港区智能闸口查验广场",
    ],
    assets: [
      "岸边集装箱装卸桥",
      "轮胎式龙门起重机",
      "高压变频船舶岸电箱",
      "光学箱号识别闸口龙门",
      "充气橡胶防撞靠船护舷",
      "航道潜水潮位观测浮标",
      "冷藏箱智能插座监测排架",
      "真空自动系泊吸盘装置",
    ],
    challenges: [
      "河口泥沙回淤压缩深水船舶富裕水深",
      "班轮集中抵港导致闸口外集卡排队积压",
      "吹填软基码头岸桥轨道出现局部沉降",
      "盐雾潮气侵蚀露天岸电插接箱触头",
      "强侧风阵风迫使空箱堆场暂停高叠作业",
      "区域拖车车架周转冷热不均影响疏港",
      "闷热静风夜晚冷藏箱压缩机告警频发",
      "高密度集装箱垛位阻挡港区对讲信号",
    ],
    methods: [
      "多波束进港航道水深扫测",
      "岸桥起升钢丝绳磁探检测",
      "闸口集卡驻留时长队列复核",
      "岸电并网谐波同步实船测试",
      "高桩码头桩基水下摄像勘查",
      "护舷压缩反力抽检校验",
      "堆场翻箱率作业日志分析",
      "船舶自动识别轨迹回放复盘",
    ],
    teams: [
      "港区引航与靠泊调度员",
      "码头大型港机维保技师",
      "泊位窗口排班计划员",
      "航道水文测绘工程师",
      "闸口集疏运现场督导",
      "港区环境监测专员",
    ],
    outcomes: [
      "智能闸口集卡平均进出周转时长缩短",
      "靠港班轮高压岸电接用比例稳步提高",
      "外航道栏门沙区段通航水深保持充裕",
      "进口高峰拆箱期堆场二次翻箱减少",
      "冷链堆场插座供电在线完好率提升",
      "新换护舷区段拖轮顶推作业更稳妥",
    ],
    seasons: [
      "秋季零售进口出货高峰",
      "冬季海雾低能见度预警期",
      "春季上游来沙回淤时段",
      "夏季农产品出口旺季",
      "年度岸桥停机大修窗口",
    ],
    frameworks: [
      "国际船舶和港口设施保安规则",
      "航道疏浚弃土倾倒许可办法",
      "港口岸电清洁空气协作公约",
      "海运危险货物积载隔离规程",
    ],
  },
  {
    title: "城市林业与公园生态管护",
    subtopics: [
      "行道树冠层健康普查",
      "树穴结构土扩容改造",
      "蛀干害虫诱捕监测",
      "运动草坪排水打孔",
      "山地步道边坡稳固",
      "草甸传粉花卉补播",
      "智能灌溉电磁阀调优",
      "风灾倒木应急清障",
    ],
    facilities: [
      "植物园市政苗木基地",
      "滨河线性绿道公园",
      "橡山区域郊野公园",
      "西岸海崖徒步栈道",
      "草谷社区运动草坪",
      "雪松溪湿地木栈道",
      "中心大道林荫树池",
      "东区社区共享果园",
    ],
    assets: [
      "承重式结构树池模块",
      "气象联动滴灌支管阀组",
      "移动式树枝粉碎覆盖车",
      "架空防腐木湿地栈道",
      "性诱剂害虫监测诱捕器",
      "生物炭堆肥表层改良剂",
      "高空绝缘修枝斗臂车",
      "太阳能步道人流计数桩",
    ],
    challenges: [
      "人行道密实垫层挤压成年行道树根系",
      "冬季道路融雪飞沫灼伤沿街常绿灌木",
      "盛夏持续少雨令新栽幼树叶片萎蔫",
      "外来入侵草本沿河岸缓冲带快速蔓延",
      "周末徒步踩踏冲刷陡坡之字形土路",
      "浅根杨柳在大风天气存在倒伏隐患",
      "隐藏阀箱渗漏导致夜间草坪灌溉浪费",
      "春季连续阴雨诱发观赏乔木叶斑病",
    ],
    methods: [
      "应力波树干空洞无损检测",
      "土壤墒情探针分层测报",
      "航拍树冠覆盖率动态制图",
      "树艺师登高树冠枯枝查验",
      "生态样方乡土植物普查",
      "草坪喷灌接水杯均匀度测试",
      "步道纵坡排水沟槽测量",
      "苗圃出圃土球根系检验",
    ],
    teams: [
      "持证市政树木养护师",
      "河道生态修复班组",
      "苗木繁育园艺技师",
      "公园节水灌溉维护员",
      "步道木作护栏巡检队",
      "流域志愿护绿小组",
    ],
    outcomes: [
      "新栽行道树首年成活率得到明显提高",
      "公交走廊夏季人行道遮阴降温更有效",
      "运动场草坪市政自来水浇灌耗量下降",
      "居民步行道上方悬垂枯枝隐患及时消除",
      "溪流缓冲带乡土野花群落覆盖更丰富",
      "秋风过境后林间步道清障复通更迅速",
    ],
    seasons: [
      "春季裸根苗木栽植窗口",
      "盛夏节水限灌管控期",
      "秋季乔木结构性修剪季",
      "冬季冰挂断枝清理期",
      "晚春生态草甸缓割保护期",
    ],
    frameworks: [
      "城市树冠均衡覆盖总体规划",
      "园林病虫害综合绿色防控政策",
      "河岸生态缓冲带退线管理规定",
      "城市绿化节水灌溉定额标准",
    ],
  },
  {
    title: "应急指挥调度与通信保障",
    subtopics: [
      "集群无线中继覆盖优化",
      "备用电源切换实战演练",
      "辅助调度系统容灾倒换",
      "防灾警报阵列例行校音",
      "移动指挥车随时出动整备",
      "光纤环网路由冗余核查",
      "呼救定位精度提升",
      "跨部门通话组互联互通",
    ],
    facilities: [
      "市级应急指挥大厅",
      "望峰山顶无线发射塔",
      "海港异地灾备接警中心",
      "北岭微波中继机房",
      "东区消防实战演训场",
      "市政地下连续性指挥室",
      "谷底补盲中继机柜房",
      "区域移动指挥车整备库",
    ],
    assets: [
      "双频数字集群中继台",
      "不间断电源逆变模块",
      "指挥席位降噪调度耳机",
      "便携式卫星回传天线",
      "全向电动防灾警报器",
      "车载加固移动数据终端",
      "蓄电池供电航标警示灯",
      "加密通话组跨网桥接网关",
    ],
    challenges: [
      "地下混凝土车库内部无线信号衰减明显",
      "区域强风暴停电期间呼救并发量暴增",
      "高山铁塔覆冰导致定向天线驻波偏移",
      "主干道管线开挖误伤通信光缆护管",
      "多部门手持终端固件版本不完全一致",
      "偏远山顶机房低温环境下电池续航缩短",
      "峡谷陡坡道路沿线移动定位存在漂移",
      "多起并发警情期间交接班席位负荷紧张",
    ],
    methods: [
      "路测车全场强网格拉网测试",
      "断电冷切换柴油机带载演练",
      "灾备中心全席位接管桌面推演",
      "天线馈线回波损耗仪表核验",
      "调度台语音清晰度盲测评估",
      "卫星应急链路时延实测",
      "手持对讲机密钥轮换更新",
      "重大警情时间轴复盘总结",
    ],
    teams: [
      "无线射频通信工程师",
      "应急接警调度主管",
      "业务连续性系统分析师",
      "特种车辆电台安装技师",
      "跨部门应急联络专员",
      "市政光缆抢修维护队",
    ],
    outcomes: [
      "地下车库等盲区手持台通话清晰度改善",
      "灾备中心席位切换全程无通话中断",
      "行政边界重叠片区救援力量派单更快",
      "偏远山顶中继站备电自持能力得到验证",
      "消防与公用事业抢险频道桥接更顺畅",
      "主干光缆受损时呼救路由自动绕行稳定",
    ],
    seasons: [
      "冬季暴雪应急保通期",
      "夏季林火烟雾联动防范期",
      "春季防汛联合演练窗口",
      "大型市民节庆安保期",
      "秋季高山铁塔防冰检查期",
    ],
    frameworks: [
      "公共安全无线电频谱管理办法",
      "应急接警响应时限考核基准",
      "城市关键业务连续性保障导则",
      "跨区域应急互助联动协议",
    ],
  },
  {
    title: "资本预算与采购合规监督",
    subtopics: [
      "跨年度现金流分期编排",
      "工程变更签证审批治理",
      "招标技术规格清晰度复核",
      "长周期设备供货缓冲",
      "全生命周期成本对标",
      "承包商质保期缺陷追踪",
      "专项拨款报账单据核对",
      "竣工后投资效益回访",
    ],
    facilities: [
      "市政财政预算评审室",
      "公共采购中心登记处",
      "重大基建项目管理办公室",
      "工务工程造价估算科",
      "区域财政审计档案室",
      "基础设施专项资助受理台",
      "资产全周期数据分析科",
      "合同履约合规合议厅",
    ],
    assets: [
      "工程造价变动指数台账",
      "节点进度款支付总账",
      "银行履约担保保函",
      "综合单价工程量清单",
      "竣工移交消缺整改清单",
      "财政专项资金核销凭证",
      "固定资产入账估值清册",
      "第三方独立造价复核稿",
    ],
    challenges: [
      "定制化高压开关柜交货期拉长挤压总工期",
      "地下未标明旧管线诱发施工现场变更签证",
      "涉海特种混凝土标段潜在投标人数量偏少",
      "初设概算与施工图预算之间出现口径偏差",
      "多项占道与管线迁移许可叠加延后进场",
      "工程质保缺陷在缺陷责任期末尾才集中暴露",
      "季节性沥青摊铺窗口偏短推高分包报价",
      "竣工图移交滞后拖慢尾款决算与资产转固",
    ],
    methods: [
      "第三方独立标底平行复核",
      "分阶段设计冻结节点审查",
      "招标前市场供方摸底座谈",
      "挣值法进度与费用偏差核查",
      "变更签证敞口台账专项审计",
      "开工前地下管线探坑摸排",
      "质保到期前联合踏勘回访",
      "投运后项目绩效后评价",
    ],
    teams: [
      "资本项目组合负责人",
      "资深注册造价工程师",
      "公共采购法务顾问",
      "财政现金流分析专员",
      "工程进度控制计划师",
      "内部审计合规复核员",
    ],
    outcomes: [
      "中标合同价与最终竣工决算偏差显著收窄",
      "长周期电气成套设备实现前置锁定排产",
      "打包合并土木标段吸引更多优质承包商竞标",
      "跨级财政专项补助资金审计留痕更加齐备",
      "因管线迁改滞后引发的窝工延误明显减少",
      "质保期满前各类零星质量缺陷得到足额整改",
    ],
    seasons: [
      "春季集中发标窗口",
      "年中预算动态平衡复核",
      "秋季资本计划听证季",
      "年末权责发生制结账期",
      "冬季前期备料筹备阶段",
    ],
    frameworks: [
      "公共采购公开透明管理条例",
      "市政资本债务限额监管办法",
      "跨级财政专项资金审计指引",
      "公共基础设施资产会计准则",
    ],
  },
];

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)] as T;
}

function pickDistinct<T>(rng: () => number, items: readonly T[], count: number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < count && pool.length > 0) {
    const idx = Math.floor(rng() * pool.length);
    const chosen = pool.splice(idx, 1)[0];
    if (chosen !== undefined) out.push(chosen);
  }
  return out;
}

const TRANSITIONS_EN = [
  "In parallel,",
  "Across the district,",
  "Following field verification,",
  "At the shift handover,",
  "During quarterly coordination,",
  "Within the same service corridor,",
  "Based on recent bench checks,",
  "Before seasonal demand shifted,",
  "From an engineering standpoint,",
  "Under current maintenance priorities,",
] as const;

const CLOSERS_EN = [
  "Notes from the walkthrough were filed in the operating register for the next planning cycle.",
  "Supervisors flagged spare-part lead times early so warehouse stock stays ahead of wear.",
  "Updated drawings were circulated to night dispatchers prior to the next weekend outage window.",
  "No unresolved safety holds remained once the revised checklist cleared internal review.",
  "Follow-up sampling was folded into standard rounds rather than opening a separate contractor callout.",
  "Crew leads logged the baseline readings so seasonal drift can be spotted during routine patrols.",
  "Cross-trained technicians shadowed the work to broaden shift coverage ahead of staff leave.",
  "Procurement officers aligned vendor call-off terms with the revised inspection cadence.",
  "Adjacent utilities shared trench schedules to avoid reopening fresh pavement surfaces.",
  "Local facility stewards confirmed that operating instructions match the updated valve and panel tags.",
] as const;

const TRANSITIONS_ZH = [
  "与此同时，",
  "在片区联动层面，",
  "结合现场复核情况，",
  "在班组交接环节，",
  "围绕季度协同安排，",
  "在同一条服务廊道内，",
  "依据近期台架校验结果，",
  "在季节性负荷切换之前，",
  "从工程技术角度看，",
  "按照当前养护优先序，",
] as const;

const CLOSERS_ZH = [
  "现场踏勘记录已归入运行总台账，供下一阶段计划编排参考。",
  "主管人员提前标示易损备件供货周期，确保库存储备跑在磨损之前。",
  "修订后的系统图纸已在周末检修窗口前同步下发至夜班调度席位。",
  "新版检查清单通过内部复核后，现场未留存未闭环的安全挂牌事项。",
  "后续复测点位已并入日常巡检路线，无需单独增派外部承包队伍。",
  "班组长已留存基准观测曲线，便于例行巡视时及时识别季节漂移。",
  "跨岗位技师全程跟班观摩，在休假高峰到来前进一步充实替班力量。",
  "采购专员同步调整了框架供货节奏，使备料到货与巡检频次保持一致。",
  "周边管线权属单位共享了开挖排期，避免新铺路面出现重复破路。",
  "属地场站管理员已确认现场操作规程与更新后的阀门和屏柜标识一致。",
] as const;

function composeEnParagraph(
  rng: () => number,
  lex: ChapterLexicon,
  pattern: number,
  otherLex: ChapterLexicon,
): string {
  const [facA, facB] = pickDistinct(rng, lex.facilities, 2);
  const [assetA, assetB] = pickDistinct(rng, lex.assets, 2);
  const [chalA, chalB] = pickDistinct(rng, lex.challenges, 2);
  const [methA, methB] = pickDistinct(rng, lex.methods, 2);
  const [teamA, teamB] = pickDistinct(rng, lex.teams, 2);
  const [outA, outB] = pickDistinct(rng, lex.outcomes, 2);
  const season = pick(rng, lex.seasons);
  const framework = pick(rng, lex.frameworks);
  const trans = pick(rng, TRANSITIONS_EN);
  const closer = pick(rng, CLOSERS_EN);
  const otherFac = pick(rng, otherLex.facilities);
  const otherTeam = pick(rng, otherLex.teams);

  switch (pattern % 12) {
    case 0:
      return `At ${facA}, ${teamA} inspected ${assetA} after ${chalA} surfaced during the ${season}. Using ${methA}, the crew isolated worn assemblies before adjacent ${assetB} suffered secondary strain. ${trans} ${outA}, keeping compliance aligned with ${framework}. ${closer}`;
    case 1:
      return `Operational logs from ${facA} and ${facB} pointed to recurring ${chalA} whenever traffic or load shifted unexpectedly. Rather than deferring repairs until ${season}, ${teamA} paired ${methA} with ${methB} to verify the condition of ${assetA}. Those adjustments delivered ${outA} alongside ${outB}. ${closer}`;
    case 2:
      return `Before approving routine renewals around ${facB}, ${teamB} compared fault histories on ${assetB} against earlier baselines collected under ${framework}. Field crews traced persistent alerts to ${chalB} and recalibrated ${assetA} during low-demand overnight windows. ${trans} managers observed ${outB} without disrupting nearby service at ${otherFac}. ${closer}`;
    case 3:
      return `Preventive rounds covering ${facA} focused heavily on ${assetA} and ${assetB} because ${season} conditions routinely amplify ${chalA}. By scheduling ${methB} ahead of peak operating weeks, ${teamA} avoided reactive callouts and maintained ${outA}. ${trans} lessons were shared with ${otherTeam} to coordinate access corridors. ${closer}`;
    case 4:
      return `Reviewers auditing ${framework} examined maintenance dossiers prepared by ${teamA} for ${facA}. Their primary concern centered on ${chalB}, which previously complicated work on ${assetB} whenever ${season} weather delayed vendor deliveries. Adopting ${methA} streamlined clearance checks and supported ${outB}. ${closer}`;
    case 5:
      return `Shift handovers at ${facB} highlighted how ${chalA} can mask early wear inside ${assetA} until ${methA} exposes subtle drift. ${teamB} revised diagnostic thresholds and staged spare seals beside ${facA} ahead of ${season}. ${trans} supervisors reported ${outA} as well as ${outB}. ${closer}`;
    case 6:
      return `Capital staging discussions between ${teamA} and ${teamB} weighed immediate refurbishment of ${assetA} at ${facA} against phased replacement of ${assetB} at ${facB}. Evidence from ${methB} showed that addressing ${chalA} early protects ${outA} and satisfies ${framework}. ${closer}`;
    case 7:
      return `When ${season} pressures coincided with ${chalB}, operators at ${facA} leaned on ${methA} to prioritize intervention along ${assetB}. Close coordination with ${otherTeam} near ${otherFac} kept staging lanes open and preserved ${outB}. ${trans} ${teamA} documented revised isolation sequences. ${closer}`;
    case 8:
      return `Technical briefings prepared for ${framework} traced how ${assetA} behaved across ${facA} and ${facB} under contrasting loads. Although ${chalA} required targeted servicing via ${methB}, upgraded monitoring on ${assetB} contributed to ${outA}. ${closer}`;
    case 9:
      return `Condition assessments led by ${teamB} confirmed that ${assetB} at ${facB} remains structurally sound once ${chalB} is controlled through periodic ${methA}. ${trans} ${teamA} scheduled joint access windows near ${otherFac} to lock in ${outB} prior to ${season}. ${closer}`;
    case 10:
      return `During ${season} readiness drills at ${facA}, ${teamA} simulated service interruptions stemming from ${chalA} while testing manual fallback on ${assetA}. Results validated by ${methB} reinforced ${outA} and clarified escalation paths under ${framework}. ${closer}`;
    default:
      return `Field debriefs compiled by ${teamA} and ${teamB} linked recent improvements at ${facB} to disciplined ${methA} across ${assetA} and ${assetB}. Addressing ${chalA} and ${chalB} in a single maintenance window yielded ${outA} while safeguarding ${outB}. ${closer}`;
  }
}

function composeZhParagraph(
  rng: () => number,
  lex: ChapterLexicon,
  pattern: number,
  otherLex: ChapterLexicon,
): string {
  const [facA, facB] = pickDistinct(rng, lex.facilities, 2);
  const [assetA, assetB] = pickDistinct(rng, lex.assets, 2);
  const [chalA, chalB] = pickDistinct(rng, lex.challenges, 2);
  const [methA, methB] = pickDistinct(rng, lex.methods, 2);
  const [teamA, teamB] = pickDistinct(rng, lex.teams, 2);
  const [outA, outB] = pickDistinct(rng, lex.outcomes, 2);
  const season = pick(rng, lex.seasons);
  const framework = pick(rng, lex.frameworks);
  const trans = pick(rng, TRANSITIONS_ZH);
  const closer = pick(rng, CLOSERS_ZH);
  const otherFac = pick(rng, otherLex.facilities);
  const otherTeam = pick(rng, otherLex.teams);

  switch (pattern % 12) {
    case 0:
      return `在${facA}，${teamA}针对${season}暴露出的${chalA}，对${assetA}开展了专项排查。班组通过${methA}提前隔离了磨损部件，避免相邻${assetB}承受连带负荷。${trans}${outA}，运行状态持续契合${framework}。${closer}`;
    case 1:
      return `${facA}与${facB}的运行日志共同反映，每当工况波动时便易出现${chalA}。${teamA}没有等到${season}再集中处置，而是结合${methA}与${methB}核验${assetA}的实时状态。相关调整带来${outA}，同时也促成${outB}。${closer}`;
    case 2:
      return `在核准${facB}例行更新前，${teamB}对照${framework}逐项比对了${assetB}的历史故障台账。现场人员将反复告警溯源至${chalB}，并利用低谷夜间窗口重新标定${assetA}。${trans}运行团队在未影响${otherFac}周边服务的前提下实现了${outB}。${closer}`;
    case 3:
      return `覆盖${facA}的预防性巡视重点围绕${assetA}与${assetB}展开，原因在于${season}往往会放大${chalA}。通过提前安排${methB}，${teamA}有效避免了被动抢修并守住了${outA}。${trans}经验做法也已通报给${otherTeam}以协同作业通道。${closer}`;
    case 4:
      return `按照${framework}开展专项复核时，评审人员重点审阅了${teamA}为${facA}编制的维保档案。核心关切集中在${chalB}，该问题曾在${season}备件物流受阻时制约${assetB}的检修进度。引入${methA}后放行复核更加紧凑，有力支撑了${outB}。${closer}`;
    case 5:
      return `${facB}的班组交接记录指出，${chalA}常会掩盖${assetA}内部早期磨损，直至通过${methA}才显现细微偏移。${teamB}据此修订了诊断阈值，并在${season}前将关键密封备件前置存放于${facA}。${trans}现场主管反馈${outA}，且${outB}。${closer}`;
    case 6:
      return `${teamA}与${teamB}在分期改造合议中，权衡了优先翻新${facA}的${assetA}与分步更换${facB}的${assetB}两种路径。来自${methB}的实测依据表明，尽早消除${chalA}既能稳固${outA}，也更符合${framework}要求。${closer}`;
    case 7:
      return `当${season}运行压力叠加${chalB}时，${facA}值守人员借助${methA}排定了${assetB}的干预先后顺序。通过与${otherFac}附近的${otherTeam}紧密配合，作业通道保持畅通并保住了${outB}。${trans}${teamA}补充归档了新版隔离步骤。${closer}`;
    case 8:
      return `面向${framework}编制的技术简报梳理了${assetA}在${facA}和${facB}不同负荷区间下的表现。虽然${chalA}仍需依托${methB}定向整治，但加装在${assetB}上的在线监测已推动实现${outA}。${closer}`;
    case 9:
      return `${teamB}主导的状态评估确认，只要坚持通过周期性${methA}压制${chalB}，${facB}的${assetB}整体结构依然可靠。${trans}${teamA}已结合${otherFac}周边排期锁定联合检修窗口，力争在${season}到来前巩固${outB}。${closer}`;
    case 10:
      return `在${facA}举行的${season}专项实战演练中，${teamA}模拟了由${chalA}引发的服务中断场景，并检验了${assetA}的手动后备切换流程。经${methB}验证的演练结果进一步巩固了${outA}，也明晰了${framework}下的分级响应路径。${closer}`;
    default:
      return `${teamA}与${teamB}联合整理的现场复盘指出，${facB}近期的稳态改善得益于对${assetA}和${assetB}规范开展${methA}。在单一检修窗口内统筹化解${chalA}与${chalB}，既实现了${outA}，又切实守住了${outB}。${closer}`;
  }
}

export interface ProseComposer {
  chapterTitle(chapterIndex: number): string;
  sectionHeading(chapterIndex: number, sectionIndex: number): string;
  nextParagraph(chapterIndex: number): string;
}

function atWrap<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error("Empty prose lexicon list.");
  return item;
}

export function createProseComposer(lang: PromptLang, seed: number): ProseComposer {
  const chapters = lang === "zh" ? CHAPTERS_ZH : CHAPTERS_EN;
  const rng = mulberry32(seed);
  const seenNormalized = new Set<string>();
  let counter = 0;

  return {
    chapterTitle(chapterIndex: number): string {
      return atWrap(chapters, chapterIndex).title;
    },
    sectionHeading(chapterIndex: number, sectionIndex: number): string {
      const lex = atWrap(chapters, chapterIndex);
      const sub = atWrap(lex.subtopics, sectionIndex);
      const fac = atWrap(lex.facilities, sectionIndex * 3 + chapterIndex);
      return lang === "zh" ? `${sub}：${fac}` : `${sub} — ${fac}`;
    },
    nextParagraph(chapterIndex: number): string {
      const lex = atWrap(chapters, chapterIndex);
      const otherLex = atWrap(
        chapters,
        chapterIndex + 1 + Math.floor(rng() * (chapters.length - 1)),
      );
      for (let attempt = 0; attempt < 24; attempt += 1) {
        const pattern = counter + attempt;
        const text =
          lang === "zh"
            ? composeZhParagraph(rng, lex, pattern, otherLex)
            : composeEnParagraph(rng, lex, pattern, otherLex);
        const key = text.replace(/\d+/g, "#").trim();
        if (!seenNormalized.has(key)) {
          seenNormalized.add(key);
          counter += 1;
          return text;
        }
      }
      // Fallback with extra cross-chapter sentence guarantees uniqueness even on very long runs.
      const fallbackOther = atWrap(chapters, chapterIndex + 5);
      const base =
        lang === "zh"
          ? `${composeZhParagraph(rng, lex, counter, otherLex)}${composeZhParagraph(rng, fallbackOther, counter + 3, lex)}`
          : `${composeEnParagraph(rng, lex, counter, otherLex)} ${composeEnParagraph(rng, fallbackOther, counter + 3, lex)}`;
      seenNormalized.add(base.replace(/\d+/g, "#").trim());
      counter += 1;
      return base;
    },
  };
}

/** Wraps English or Chinese prose cleanly into fixed-width PDF lines that fit 612pt pages. */
export function wrapPdfLines(text: string, lang: PromptLang): string[] {
  if (lang === "zh") {
    const maxChars = 34;
    // Keep contiguous ASCII/numeric/percent runs intact so figures never split across lines.
    const tokens = text.match(/[A-Za-z0-9]+(?:[.,][A-Za-z0-9]+)*%?|\s+|./gu) ?? [];
    const lines: string[] = [];
    let current = "";
    for (const token of tokens) {
      if (current.length > 0 && current.length + token.length > maxChars) {
        lines.push(current.trimEnd());
        current = token.trimStart();
      } else {
        current += token;
      }
    }
    if (current.trim().length > 0) lines.push(current.trimEnd());
    return lines;
  }
  const maxCols = 78;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCols) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}
