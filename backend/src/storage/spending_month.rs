use std::fmt;

use time::{Month, OffsetDateTime};

use super::storage_error::StorageError;

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct SpendingMonth(String);

impl SpendingMonth {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn current_utc() -> Self {
        let now = OffsetDateTime::now_utc();
        Self::from_year_month(now.year(), now.month() as u8)
            .expect("current UTC year-month should be valid")
    }

    pub fn from_year_month(year: i32, month: u8) -> Result<Self, StorageError> {
        if !(0..=9999).contains(&year) {
            return Err(StorageError::Validation("month must use YYYY-MM"));
        }
        Month::try_from(month).map_err(|_| StorageError::Validation("month must use YYYY-MM"))?;
        Ok(Self(format!("{year:04}-{month:02}")))
    }

    pub fn previous(&self) -> Option<Self> {
        let year = self.0[0..4].parse::<i32>().ok()?;
        let month = self.0[5..7].parse::<u8>().ok()?;
        let (prev_year, prev_month) = if month == 1 {
            (year - 1, 12)
        } else {
            (year, month - 1)
        };
        Self::from_year_month(prev_year, prev_month).ok()
    }
}

impl TryFrom<&str> for SpendingMonth {
    type Error = StorageError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        let bytes = value.as_bytes();
        if bytes.len() != 7
            || bytes[4] != b'-'
            || !bytes[0..4].iter().all(u8::is_ascii_digit)
            || !bytes[5..7].iter().all(u8::is_ascii_digit)
        {
            return Err(StorageError::Validation("month must use YYYY-MM"));
        }

        let month = value[5..7]
            .parse::<u8>()
            .map_err(|_| StorageError::Validation("month must use YYYY-MM"))?;
        Month::try_from(month).map_err(|_| StorageError::Validation("month must use YYYY-MM"))?;

        Ok(Self(value.to_string()))
    }
}

impl fmt::Display for SpendingMonth {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::SpendingMonth;

    #[test]
    fn parses_valid_months() {
        for valid in ["2026-01", "2026-12", "1999-06", "2000-02"] {
            let month = SpendingMonth::try_from(valid).expect("month should parse");
            assert_eq!(month.as_str(), valid);
            assert_eq!(month.to_string(), valid);
        }
    }

    #[test]
    fn rejects_malformed_months() {
        for invalid in [
            "",
            "2026",
            "2026-1",
            "2026-00",
            "2026-13",
            "2026-01-01",
            "2026/01",
            "+202-01",
            "-202-01",
            "2026-+1",
            " 2026-01",
            "2026-01 ",
            "abcd-01",
            "2026-ab",
        ] {
            let err = SpendingMonth::try_from(invalid).expect_err("malformed month should fail");
            assert_eq!(
                err.to_string(),
                "month must use YYYY-MM",
                "input={invalid:?}"
            );
        }
    }

    #[test]
    fn computes_previous_calendar_month_including_year_rollover() {
        assert_eq!(
            SpendingMonth::try_from("2026-06").unwrap().previous(),
            Some(SpendingMonth::try_from("2026-05").unwrap())
        );
        assert_eq!(
            SpendingMonth::try_from("2027-01").unwrap().previous(),
            Some(SpendingMonth::try_from("2026-12").unwrap())
        );
        assert_eq!(SpendingMonth::try_from("0000-01").unwrap().previous(), None);
    }
}
