# OpenTrader (third-party attribution)

Some GRID line-spacing mathematics in `apps/api/src/paper-trading/backtest.ts`
(`calcGridLines`) is adapted from the OpenTrader project
(https://github.com/Open-Trader/opentrader), used under the Apache License 2.0
(Copyright 2024 bludnic). Changes: reimplemented on native numbers per
ADR-0016 (no Big.js), added geometric spacing, integrated into the
ChainTelescope replay planner.

The full Apache-2.0 text ships with this adaptation as
[`opentrader-apache-2.0.txt`](opentrader-apache-2.0.txt) (Apache-2.0
§4(a)); no
OpenTrader code beyond this adaptation — and no OpenTrader name or logo — is
included in this codebase. The DCA validation invariant "stop-loss percent
exceeds the largest safety deviation" follows the same upstream project's
`ZDcaBotSettingsRefine` design.
