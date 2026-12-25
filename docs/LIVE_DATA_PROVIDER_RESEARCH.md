# Live data provider research

Research checked on 2026-11-25/26 against official SportsDataIO documentation and pricing pages. Endpoint access is subscription-dependent; the existence of an endpoint in documentation is not proof that the configured account is authorized for it.

## Verified coverage facts

- SportsDataIO's official NCAA men's basketball product page describes real-time coverage of every men's Division I game and lists live scores, game state and team/player statistics. The official API documentation labels `Games - by Date [Live & Final]` as a live game-state feed and documents live-and-final game box-score feeds. The documented game endpoint requires a subscription. Coverage and live box scores are not usable through the app until the relevant account is confirmed authorized.
- The official NCAA football API documents date-based live-and-final games with live down/distance and game clock, and lists live box-score/team-stat feeds. Its docs note the free API trial may provide only an unrelated competition, so a trial key is not evidence of real FBS data access.
- NFL, NBA and NHL have SportsDataIO API documentation listing game-state/scores and live/final stats and play-by-play endpoints. This project must verify sport-specific subscription access before using any feed.
- SportsDataIO pricing is scoped and quoted by license. The official pricing page states trial data are intentionally scrambled/inaccurate and not for production. It describes commercial rights as license-specific, including display, caching/storage and analytics subject to contract; raw data resale/redistribution is not permitted. Personal-project use is directed to Discovery Lab. No subscription has been purchased or authorized by this implementation.
- The official CBB live score documentation gives examples and endpoint behavior for `Games - by Date [Live & Final]`; the app's provider adapter targets the versioned `GamesByDate/{date}` route and requires an explicit live-license configuration gate.

## Implementation rule

A provider key configured in the environment is not sufficient to show live scores. The adapter requires both `SPORTSDATAIO_LIVE_AUTHORIZED=true`, `SPORTSDATAIO_LICENSE_SCOPE=personal|commercial`, and `SPORTSDATAIO_MODE=licensed`. Without those values it returns an unavailable state and never calls the live-score endpoints. Provider authorization failures, stale records and missing clock/score/stat fields remain explicit; they are not replaced by synthetic values.

## Official references

- [SportsDataIO NCAA men's basketball overview](https://sportsdata.io/ncaa-college-basketball-api)
- [SportsDataIO NCAA men's basketball API documentation](https://sportsdata.io/developers/api-documentation/ncaa-basketball)
- [SportsDataIO NCAA football API documentation](https://sportsdata.io/developers/api-documentation/ncaa-football)
- [SportsDataIO NFL API documentation](https://sportsdata.io/developers/api-documentation/nfl)
- [SportsDataIO NBA API documentation](https://sportsdata.io/developers/api-documentation/nba)
- [SportsDataIO NHL API documentation](https://sportsdata.io/developers/api-documentation/nhl)
- [SportsDataIO pricing and trial terms](https://sportsdata.io/pricing)
- [CollegeFootballData API tiers](https://collegefootballdata.com/api-tiers)
