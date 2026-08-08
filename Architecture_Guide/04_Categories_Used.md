# oneREPORT Chatbot — Categories Used

## What This Document Covers

The system evaluates every question across a fixed set of business categories. This document defines each category, its confirmed options (from the real dataset), how it maps to SQL, and the rules that suppress it when it is not relevant.

---

## Why Categories Exist

The system does not parse SQL intent freely. Instead, it evaluates a controlled vocabulary of business dimensions. This makes the system consistent, auditable, and schema-grounded. Every option that appears in a clarification panel is backed by a catalog entry and a schema availability check. If a column does not exist in the live database, its option disappears automatically.

---

## Independent Categories

These eight categories can be resolved in any order. They are evaluated in Round 1 of the clarification gate.

### metric

What numeric outcome does the user want?

| Key | Label | SQL fragment |
|---|---|---|
| 1 | Gross commission earned | SUM(commission."Commission_Amount") |
| 2 | Net commission after deductions | CTE via commissions_identifiers WHERE @Reductions |
| 3 | Approved payments received | SUM(payment."Amount") + payment_status=Approved join |
| 4 | All payments (any status) | SUM(payment."Amount") |
| 5 | Deal count | COUNT(DISTINCT opportunity."Opportunity_Id") |
| 6 | Contract value | SUM(opportunity."Sale_Amount") |
| 7 | System size (kW) | SUM(opportunity."System_Size_kWDC") |
| 8 | Chargebacks | SUM(opportunity."Sales_Charge_Back_Amount") |
| 9 | Override commissions only | commission."Commission_Overridden" = TRUE |
| 10 | Minimum commissions only | commission."Roof_Minimum_Commission_Ind" = TRUE |

Default: All products (6).

METRIC/TABLE EXCLUSIVITY RULE: gross commission (option 1) uses only the commission table aggregate. Approved payments (option 3) uses only the payment table aggregate. Never join both for the same aggregate in one query.

Net commission (option 2) uses a CTE: commissions_identifiers joined to application_metadata WHERE Application_Metadata_Display_Name = '@Reductions', summed as total_deductions, then subtracted from Commission_Amount.

### product

Which product line does the question apply to?

| Key | Label | SQL fragment |
|---|---|---|
| 1 | Solar only | Product_Category = 'Solar' |
| 2 | Roofing only | Product_Category ILIKE '%Roof%' |
| 3 | Battery only | Product_Category ILIKE '%Battery%' (battery-only label) |
| 4 | R&R only | Product_Category ILIKE '%R&R%' |
| 5 | Solar + Battery | Product_Category ILIKE '%Solar%' AND ILIKE '%Battery%' |
| 6 | All products | (no filter) |

Default: All products (6). Solar + Battery maps to Actual_Install_Date, not Battery_Install_Date, because it is not a pure battery-only query.

Not applicable when: question names a specific payment type (demo bonus, advance, contract bonus, LOI bonus).

### division

Which sales division should be included?

| Key | Label | SQL fragment |
|---|---|---|
| 1 | All divisions | (no filter) |
| 2 | Direct + Traditional | Sales_Division IN ('Sales- Direct','Sales- Traditional') |
| 3 | Sales- Direct only | Sales_Division = 'Sales- Direct' |
| 4 | Sales- Outreach only | Sales_Division = 'Sales- Outreach' |
| 5 | Sales- Traditional only | Sales_Division = 'Sales- Traditional' |
| 6 | Call Center / Inside Sales | Sales_Division IN ('Call Center','Inside Sales') |

Division also controls the date column: Direct/Traditional use Actual_Install_Date, Outreach uses Demo_Date. This drives the date_column derivation in the clarification gate.

Not applicable when: question names a payment type.

### employment

Which rep employment status should be included?

| Key | Label | SQL fragment |
|---|---|---|
| 1 | Active reps only | contact."Employment_Status" = 'Active' |
| 2 | All reps including former | (no filter) |
| 3 | Former / inactive only | contact."Employment_Status" IN ('Inactive','Not Active') |
| 4 | Transfer reps only | contact."Employment_Status" = 'Transfer' |

Confirmed values from real data: Active, Not Active, Inactive, Transfer. The old "Inactive" literal now covers both 'Inactive' and 'Not Active' in the SQL fragment.

### rep_role

Which role relationship on the deal should be used?

| Key | Label | SQL join fragment |
|---|---|---|
| 1 | All reps | (no join filter) |
| 2 | Trinity Salesperson | JOIN contact c ON o."Trinity_Salesperson_Id" = c."Contact_Id" |
| 3 | Lead Generator | JOIN contact c ON o."Lead_Generator_Id" = c."Contact_Id" |
| 4 | SDR / Inside Sales | JOIN contact c ON o."SDR_Inside_Sales_Id" = c."Contact_Id" |
| 5 | Battery Salesperson | JOIN contact c ON o."Battery_Salesperson_Id" = c."Contact_Id" |
| 6 | Roofing Salesperson | JOIN contact c ON o."Roofing_Salesperson_Id" = c."Contact_Id" |
| 7 | R&R Salesperson | JOIN contact c ON o."R_R_Salesperson_Id" = c."Contact_Id" |
| 8 | Account Executive | JOIN contact c ON o."Account_Executive_Id" = c."Contact_Id" |
| 9 | Prime Closer | JOIN contact c ON o."Prime_Closer_Id" = c."Contact_Id" |
| 10 | By commission trigger role | GROUP BY commission_rule_trigger."Commission_Rule_Trigger_Name" |

Note: rep_role options use join_sql, not a simple WHERE filter. _full_options returns join_sql or sql correctly. Option 10 requires commission_rule."Commission_Rule_Trigger_Id" to exist in the schema.

Not applicable when: question names a payment type.

### stage

Which pipeline stage should be included?

| Key | Label | SQL fragment |
|---|---|---|
| 1 | All stages | (no filter) |
| 2 | Signed, not yet installed (4-8) | Stage LIKE '4%' OR '5%' OR '6%' OR '7%' OR '8%' |
| 3 | Installation in progress (9) | Stage LIKE '9%' |
| 4 | Complete / finalized (10) | Stage LIKE '10%' |
| 5 | Lost / cancelled | Stage ILIKE '%Lost%' OR ILIKE '%Cancelled%' |

Confirmed real stage values: 1=Appointment Set, 4=Contract Signed, 7=Permit, 9=Installation, 10=Project Complete. "Opportunity finalized" always means Stage LIKE '10%'.

Not applicable when: question has no pipeline or lifecycle dimension (most money and count queries).

### location

Which geographic dimension applies?

| Key | Label | SQL column |
|---|---|---|
| 1 | Sales territory | opportunity."Sales_Territory" |
| 2 | Office | contact."Sales_Office" |
| 3 | Appointment territory | contact."Appointment_Territory" |
| 4 | State | opportunity."Sales_Territory_State_Code" |

Not applicable when: question has no geographic scope.

### payment_status

Which payment statuses count?

| Key | Label | SQL fragment |
|---|---|---|
| 1 | Approved only | payment_status_name = 'Approved' |
| 2 | Approved + Approved-On Hold | payment_status_name IN ('Approved','Approved-On Hold') |
| 3 | Unpaid only (Created or On Hold) | payment_status_name IN ('Created','On Hold') |
| 4 | All except Rejected | payment_status_name != 'Rejected' |
| 5 | All statuses | (no filter) |

Confirmed values from real data: Created, Approved, Rejected, On Hold, Approved-On Hold.

Not applicable when: question is about commission earned (commission table), not payments received (payment table).

---

## Dependent Date Categories

Resolved after the independent categories, because the right date column depends on product and division.

### date_column

Derived deterministically from the final product and division SQL fragments, not from label strings. Logic:

| Product/Division SQL | Date column |
|---|---|
| Outreach in division sql | opportunity."Demo_Date" |
| Direct or Traditional in division sql | opportunity."Actual_Install_Date" |
| Battery-only label exactly | opportunity."Battery_Install_Date" |
| Roofing-only label exactly | opportunity."Roofing_Install_Date" |
| R&R or reinstall in label | opportunity."Reinstall_Date" |
| All other (Solar, Solar+Battery, All) | opportunity."Actual_Install_Date" |

### timeframe

The time range applied to the date_column.

If the ambiguity mapper returned date_window=clear with start and end ISO dates, those are used directly without asking. If date_window=ambiguous and no default is set:

- sales_rep role: Last 2 months (CURRENT_DATE - 61 days)
- All other roles: This year (BETWEEN 'YYYY-01-01' AND 'YYYY-12-31')

All-time is opt-in only. Stating "all time" in the question or setting CONFIG_DEFAULTS["timeframe"] = "All time" are the two ways to get it.

---

## CONFIG_DEFAULTS

User-configurable standing answers. When a category has a default and the question does not override it, the default is applied silently and shown in the confirm panel as "your default."

```python
CONFIG_DEFAULTS = {
    "product":        None,
    "division":       None,
    "employment":     None,
    "payment_status": None,
    "timeframe":      None,
    "metric":         None,
}
```

Accepts option key ("1"), exact label, or case-insensitive partial label.

---

## Business Term Synonym Mappings

The following business terms are resolved via _schema_synonyms in Supabase:

| Business term | Maps to |
|---|---|
| PPA Bonus | commission_rule."Commission_Rule_Name" LIKE '%PPA Bonus%' |
| one-time payment | commission_rule."Commission_Rule_Name" LIKE '%One Time%' |
| override type | commission_rule_type."Commission_Rule_Type_Name" LIKE 'Employee Override%' |
| club membership | contact_rate_incentive_modifier."Club_Level" WHERE Active_Ind=1 |
| backend bonus | payment_type_name = 'Back-End Bonus' |
| eligible for advance | contact."Prime_Eligibility_End_Date" > CURRENT_DATE |
| minimum commission | commission."Roof_Minimum_Commission_Ind" = TRUE |
| opportunity finalized | opportunity."Stage" LIKE '10%' |
| overdue | Payment_Due_Date < CURRENT_DATE AND status IN (Created, On Hold) AND date < 2030-01-01 |
| coming due | Payment_Due_Date >= CURRENT_DATE AND status IN (Created, On Hold) AND date < 2030-01-01 |

The 2030-01-01 sentinel guard is required because 18 payment rows have Payment_Due_Date = 2999-12-31 as a placeholder.

---

## Boolean Columns

The following columns are BOOLEAN in Supabase. SQL must use = TRUE or = FALSE. Using = 1 or = 0 raises a type error and wastes a retry.

- commission."Commission_Finalized"
- commission."Commission_Overridden"
- commission."Roof_Minimum_Commission_Ind"
- contact."Is_Deleted"
- payment."Show_In_Dashboard_Ind"
- opportunity."Appointment_Confirmed"
- opportunity."PPA_Bonus_Disqualified"
