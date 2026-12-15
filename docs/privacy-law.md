# Student privacy and data protection: research notes (P07-M01)

**This is not legal advice and Kinetics makes no compliance claim.** These notes record what the project found, on 2026-12-12, about the laws a school or club is likely to meet when it uses Kinetics with real athletes, and what the software does about each point. A school that wants to use Kinetics with real students needs its own legal review first (ROADMAP P07; CLAUDE.md). Where a point below could not be confirmed from a primary or official source, it says so.

Sources are numbered after those in `docs/architecture.md` §8 (S1–S47) and listed at the end.

## 1. Who is responsible for the data

Kinetics is self-hosted software. A school or club that runs it is the party that collects and holds the data; Cyclebyte does not receive it (no telemetry home, no analytics; CLAUDE.md). This matters for every law below, because most of them place duties on the **operator** of an online service or the **controller** of data. Optional managed hosting (if ever offered) would make its operator a service provider to the school, which raises the contract duties described in §2 and §4; that is out of scope until it is approved.

## 2. United States

### 2.1 FERPA (Family Educational Rights and Privacy Act)

- **Fact [S20][S48]:** Schools generally need written consent before disclosing personally identifiable information from education records. Under the "school official" exception they may disclose to an outside party, such as a software provider, that performs a service the school would otherwise use employees for, has a legitimate educational interest, is under the school's **direct control** with respect to use and maintenance of the records, and is bound by FERPA's limits on use and re-disclosure.
- **Assumption, not confirmed:** whether training telemetry kept by a coach is an "education record" depends on how the school maintains it. The project did not find Department of Education guidance on athletic-tracking data specifically.
- **What Kinetics does:** a self-hosted install keeps the records on the school's own server, under its direct control. Retention, deletion and export are under the school's control (deletion and retention settings are P09-M03 / P10-M04; export exists since P03-M04 and is now audited). Access is limited to named accounts in the school's organization, with roles. The access audit records exports (started, and whether they finished sending), athlete-history reads (whether they completed), season and session-sheet reads and every recorded change; other reads of athlete data, such as session pages, replay and the live view, are not audited individually (§6 of `docs/security.md` lists the events).

### 2.2 COPPA (Children's Online Privacy Protection Rule)

- **Fact [S21][S49]:** The FTC's amended COPPA Rule was published 2025-04-22, took effect 2025-06-23, and regulated entities had to comply by 2026-04-22. The FTC did **not** finalize its proposed provisions that would have codified school authorization of ed-tech collection on parents' behalf, citing possible future FERPA changes.
- **Fact [S49]:** COPPA applies to operators of online services directed to children under 13, or with actual knowledge that they collect personal information from children under 13.
- **Consequence for Kinetics:** many high school athletes are 14–18, but some programs (middle school, youth clubs) include under-13s. The school authorization question is unsettled in the rule text. Kinetics collects no athlete email or account; athletes are a school-controlled identifier and a display name. Athletes do not sign in during P07-M01; the iOS athlete app (P08) will need its own review before any under-13 use.

### 2.3 State student-privacy laws

- **Fact [S50][S51]:** New York Education Law § 2-d and its regulations (8 NYCRR Part 121, effective January 2020) require an educational agency to have a data protection agreement with any third-party contractor that receives student data, and NYSED publishes a model agreement and a parents' bill of rights.
- **Not confirmed from a primary source in this research pass:** California's Student Online Personal Information Protection Act (SOPIPA, Cal. Bus. & Prof. Code § 22584) and Illinois' Student Online Personal Protection Act (SOPPA, 105 ILCS 85). From secondary knowledge: SOPIPA bars operators of K-12 services from targeted advertising, profiling and sale of student data and requires reasonable security and deletion on a school's request; SOPPA requires operators to publish the data they collect, sign agreements with schools and notify breaches. These must be checked against the statute text before anyone relies on them.
- **What Kinetics does:** no advertising, no profiling for non-educational purposes, no sale (CLAUDE.md principles). The software runs under the school's control, so a self-hosting school is not sharing data with a third-party contractor by using it. A managed-hosting operator would be one, and would need agreements of this kind.

## 3. International

### 3.1 EU and UK GDPR

- **Fact [S52][S53]:** heart-rate measurements are generally treated as data concerning health, a special category under Article 9. Processing it needs both an Article 6 lawful basis and an Article 9 condition; legitimate interests is not an Article 9 condition. Explicit consent is the usual route for sport clubs.
- **Not covered by this research pass:** Article 8's age thresholds for information-society services (member states set 13–16) and how they apply to a school's own processing. A club in the EU/UK needs local advice.
- **What Kinetics does:** heart rate is only recorded when a device sends it during an authorized session; unknown is null. Data stays with the club (controller). Role-based access limits who can read it; athlete-history reads and exports are audited, other reads are not (`docs/security.md` §6).

### 3.2 Philippines: Data Privacy Act of 2012 (RA 10173)

- **Fact [S54]:** RA 10173 is administered by the National Privacy Commission (NPC). It defines consent as a freely given, specific, informed indication of will; its implementing rules say consent must be evidenced by written, electronic or recorded means and may be given by a lawful representative.
- **Not confirmed:** the Act's exact treatment of health information as "sensitive personal information" and the rules for minors' consent. These need the Act's full text and current NPC circulars.

## 4. What this means for the product (decisions, not legal conclusions)

1. No real student data until the owner authorizes it after P07 security verification (unchanged).
2. Every install is a set of **organizations**; data never crosses organizations, and an account belongs to exactly one.
3. Access is by named account with a role; there is no anonymous read of athlete data.
4. Device credentials are session-scoped and stop working when the session ends, so tracking ends with the session.
5. Exports, athlete-history, season and session-sheet reads, and every recorded change are audited (the listed events only; other reads of athlete data are not), and the audit is visible to the organization's administrators. An audited export or read records what the server did (started, finished sending, failed), not that a person opened the data.
6. Kinetics will never say it is FERPA, COPPA, GDPR or state-law compliant. Documentation tells schools which questions to take to their own counsel (this file).
7. (P07-M02) Rosters hold only a school-controlled identifier, a display name, jersey, positions and a device: no email, date of birth, contact, grade or medical fields. Search summaries of 34 CFR § 99.3 (checked 2026-12-12; eCFR and the 2022 govinfo edition) say sports participation and athletes' height and weight may be directory information, but a student identification number generally is not; so a school may prefer a team-specific code to its student number. Notes warn coaches not to record health or medical information. Details: `docs/teams.md` §1.

## 5. Sources (checked 2026-12-12)

Most were read as search-result summaries of the official page; full texts were not read unless noted.

| ID | Source | URL |
|---|---|---|
| S48 | U.S. Dept. of Education, Student Privacy Policy Office — "When does the school official exception allow…" (FAQ) | https://studentprivacy.ed.gov/faq/when-does-school-official-exception-allow-school-or-lea-non-consensually-disclose-education |
| S49 | Federal Register 90 FR 16918 (2025-04-22), Children's Online Privacy Protection Rule, final rule (govinfo HTML) | https://www.govinfo.gov/content/pkg/FR-2025-04-22/html/2025-05904.htm |
| S50 | NYSED — Data Privacy and Security: legal resources, policies and guidance | https://www.nysed.gov/data-privacy-security/legal-resources-policies-and-guidance |
| S51 | NYSED — Regulations strengthen data privacy and security (Part 121) | https://www.nysed.gov/data-privacy-security/regulations-strengthen-data-privacy-and-security |
| S52 | Penningtons Manches Cooper — GDPR in sport: trying wearables on for size (law-firm commentary) | https://www.penningtonslaw.com/insights/gdpr-in-sport-trying-wearables-on-for-size/ |
| S53 | Lewis Silkin (2026-05-28) — Wearable technology in elite sport: legal considerations (law-firm commentary) | https://www.lewissilkin.com/en/insights/2026/05/28/wearable-technology-in-elite-sport-legal-considerations |
| S54 | National Privacy Commission (Philippines) — Data Privacy Act of 2012 and IRR as amended | https://www.privacy.gov.ph/data-privacy-act/ |

Security standards (NIST SP 800-63B-4, OWASP) are listed in `docs/security.md`.
