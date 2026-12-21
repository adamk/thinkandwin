// Expiring SPXW, ET. https://www.cboe.com/about/hours/us-options/
// Outside the published years, never authorize a new timed exit.
use chrono::{Datelike, NaiveDate};

pub(crate) fn close(date: NaiveDate) -> Option<u32> {
    if date.weekday().number_from_monday() > 5 {
        return Some(0);
    }
    Some(match date.format("%Y%m%d").to_string().as_str() {
        "20261127" | "20261224" | "20271126" => 780,
        "20260101" | "20260119" | "20260216" | "20260403" | "20260525" | "20260619"
        | "20260703" | "20260907" | "20261126" | "20261225" | "20270101" | "20270118"
        | "20270215" | "20270326" | "20270531" | "20270618" | "20270705" | "20270906"
        | "20271125" | "20271224" => 0,
        _ if matches!(date.year(), 2026 | 2027) => 960,
        _ => return None,
    })
}

#[derive(Clone, serde::Serialize, serde::Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Schedule {
    day: String,
    minutes: u32,
    cap: i64, // hundredths of a point, independent of the stop cap
}

pub(super) fn validate(
    take: i64,
    schedule: Option<&Schedule>,
    width: i64,
    day: &str,
) -> Result<(), String> {
    let error = "Confirm an exit time and a separate nickel debit cap below width, or choose hold.";
    let Some(s) = schedule else {
        return if take == 100 {
            Err(error.into())
        } else {
            Ok(())
        };
    };
    if take != 100 || s.day != day {
        return Err(error.into());
    }
    if s.minutes == 0 && s.cap == 0 {
        return Ok(());
    }
    let date = NaiveDate::parse_from_str(day, "%y%m%d").map_err(|_| error)?;
    if !matches!(s.minutes, 10 | 15 | 20 | 30)
        || s.cap < 5
        || s.cap % 5 != 0
        || s.cap >= width
        || !close(date).is_some_and(|end| end > 570)
    {
        return Err(error.into());
    }
    Ok(())
}

impl Schedule {
    pub(super) fn limit_at(
        &self,
        date: NaiveDate,
        minute: u32,
        debit: i64,
        width: i64,
    ) -> Option<i64> {
        let end = close(date)?;
        if self.minutes == 0
            || debit <= 0
            || debit >= width
            || validate(100, Some(self), width, &date.format("%y%m%d").to_string()).is_err()
            || !(end - self.minutes..end).contains(&minute)
        {
            return None;
        }
        Some(((debit + 4) / 5 * 5).min(self.cap))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sessions_caps_and_hold() {
        for (day, end) in [
            ("260720", 960),
            ("261221", 960),
            ("261127", 780),
            ("261224", 780),
            ("271126", 780),
        ] {
            let date = NaiveDate::parse_from_str(day, "%y%m%d").unwrap();
            for minutes in [10, 15, 20, 30] {
                let s = Schedule {
                    day: day.into(),
                    minutes,
                    cap: 125,
                };
                assert_eq!(s.limit_at(date, end - minutes - 1, 112, 1000), None);
                assert_eq!(s.limit_at(date, end - minutes, 112, 1000), Some(115));
                assert_eq!(s.limit_at(date, end - 1, 162, 1000), Some(125));
                assert_eq!(s.limit_at(date, end, 112, 1000), None);
                assert!(validate(75, Some(&s), 1000, day).is_err());
            }
        }
        let mut s = Schedule {
            day: "261224".into(),
            minutes: 0,
            cap: 0,
        };
        assert_eq!(
            s.limit_at(
                NaiveDate::from_ymd_opt(2026, 12, 24).unwrap(),
                775,
                100,
                1000
            ),
            None
        );
        assert!(validate(100, None, 1000, "261224").is_err());
        for (day, minutes, cap) in [
            ("261225", 20, 100),
            ("280103", 20, 100),
            ("261224", 9, 100),
            ("261224", 20, 0),
            ("261224", 20, 101),
            ("261224", 20, 1000),
        ] {
            s = Schedule {
                day: day.into(),
                minutes,
                cap,
            };
            assert!(validate(100, Some(&s), 1000, day).is_err());
        }
    }
}
