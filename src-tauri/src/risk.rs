// Synthetic session. No system clock, account state or broker adapter.
#[derive(serde::Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Ticket {
    side: String,
    scenario: String,
    strike: u32,
    width: u32,
    qty: u32,
    // All monetary inputs are cents. Credit is quoted per unit.
    credit: u32,
    fee: u32,
    cap: u32,
    total: u32,
    used: u32,
}

#[derive(serde::Serialize, Debug)]
pub struct Preview {
    short: String,
    long: String,
    gross: i64,
    risk: i64,
    gain: i64,
    // Index points scaled by 10,000 to include cents of fees per spread.
    breakeven: i64,
    remaining: i64,
    blocks: Vec<&'static str>,
}

pub fn calculate(t: Ticket) -> Result<Preview, &'static str> {
    match t.scenario.as_str() {
        "ok" => (),
        "closed" => return Err("Session closed"),
        "mix" | "next" | "am" => return Err("Both legs must be SPXW, PM and 0DTE"),
        _ => return Err("Unknown simulation"),
    }
    let direction: i64 = match t.side.as_str() {
        "P" => -1,
        "C" => 1,
        _ => return Err("Choose puts or calls"),
    };
    let short = i64::from(t.strike);
    let width = i64::from(t.width);
    let long = short + direction * width;
    if !(1..=99999).contains(&short) || !(1..=99999).contains(&long) {
        return Err("Strike outside the simulation range");
    }
    if !(1..=20).contains(&t.qty) {
        return Err("Choose 1 to 20 spreads");
    }
    let credit = i64::from(t.credit);
    if credit == 0 || credit % 5 != 0 || credit >= width * 100 {
        return Err("Use a positive nickel increment below the width");
    }
    let symbol = |k: i64| format!("SPXW  261216{}{:08}", t.side, k * 1000);
    let qty = i64::from(t.qty);
    let net = credit * 100 - i64::from(t.fee);
    if net <= 0 {
        return Err("Fees consume the entire credit");
    }
    let gross = (width * 100 - credit) * 100 * qty;
    let risk = gross + i64::from(t.fee) * qty;
    let remaining = i64::from(t.total) - i64::from(t.used) - risk;
    let mut blocks = Vec::new();
    if risk > i64::from(t.cap) {
        blocks.push("Trade cap exceeded");
    }
    if remaining < 0 {
        blocks.push("Total cap exceeded");
    }
    Ok(Preview {
        short: symbol(short), long: symbol(long), gross, risk, gain: net * qty,
        breakeven: short * 10000 + direction * net, remaining, blocks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Ticket {
        Ticket {
            side: "P".into(), scenario: "ok".into(), strike: 6800, width: 20,
            qty: 1, credit: 100, fee: 0, cap: 190000, total: 300000, used: 110000,
        }
    }
    #[test]
    fn put_exact_caps() {
        let p = calculate(example()).unwrap();
        assert_eq!(p.long, "SPXW  261216P06780000");
        assert_eq!((p.risk, p.gain, p.breakeven), (190000, 10000, 67990000));
        assert!(p.blocks.is_empty());
    }
    #[test]
    fn call_with_fees() {
        let p = calculate(Ticket {side: "C".into(), fee: 1, ..example()}).unwrap();
        assert_eq!(p.long, "SPXW  261216C06820000");
        assert_eq!((p.blocks.len(), p.risk, p.breakeven), (2, 190001, 68009999));
    }
    #[test]
    fn scale_quantity() {
        let p = calculate(Ticket {qty: 2, fee: 250, ..example()}).unwrap();
        assert_eq!((p.risk, p.gain), (380500, 19500));
    }
    #[test]
    fn invalid_inputs() {
        for t in [
            Ticket {qty: 0, ..example()}, Ticket {qty: 21, ..example()},
            Ticket {width: 0, ..example()}, Ticket {credit: 102, ..example()},
            Ticket {credit: 2000, ..example()}, Ticket {strike: 20, ..example()},
            Ticket {fee: 10000, ..example()}, Ticket {side: "?".into(), ..example()},
        ] {
            assert!(calculate(t).is_err());
        }
    }
    #[test]
    fn reject_other_sessions() {
        for s in ["mix", "next", "am", "closed", "unknown"] {
            assert!(calculate(Ticket {scenario: s.into(), ..example()}).is_err());
        }
    }
}
