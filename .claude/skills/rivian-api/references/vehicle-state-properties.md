# Vehicle State Properties Reference

All properties confirmed working via live API testing (re-verified December 13, 2026, on a 2025 R1S, software 2026.41.0, through the deployed connector: the full default set in one request, plus the `btm*` failure statuses, `gnssError`, `batteryNeedsLfpCalibration` and `remoteChargingAvailable`).
All return `{ timeStamp, value }` unless noted in the Custom Templates section.

Units are determined by the user's in-vehicle settings (km/miles, °C/°F). The API returns raw values without unit metadata. User unit preferences (`distanceUnit`, `temperatureUnit`, `pressureUnit`) are available on `currentUser.settings` (each `{ value }`) but are commonly `null`.

**`vehicleMileage` is in METERS, not km.** Live example: `47393698` = 47,394 km ≈ 29,449 mi. Divide by 1000 for km. (An earlier revision of this doc wrongly labeled it km - corrected July 2026.) `distanceToEmpty` follows the user's in-vehicle distance setting.

## Custom Templates

Three properties require non-standard fragment templates (defined in `TEMPLATE_MAP` in `src/rivian-api.ts`):

| Property          | Fragment                                                          |
| ----------------- | ----------------------------------------------------------------- |
| `cloudConnection` | `{ lastSync isOnline }`                                           |
| `gnssLocation`    | `{ latitude longitude timeStamp }`                                |
| `gnssError`       | `{ timeStamp positionVertical positionHorizontal speed bearing }` |

## Connectivity

| Property          | Value type | Example                                                       |
| ----------------- | ---------- | ------------------------------------------------------------- |
| `cloudConnection` | custom     | `{ isOnline: true, lastSync: "2026-04-09T22:14:47Z" }`        |
| `gnssLocation`    | custom     | `{ latitude: 40.066, longitude: -105.287, timeStamp: "..." }` |
| `gnssAltitude`    | Float      | `1695.9`                                                      |
| `gnssSpeed`       | Int        | `0` (GPS speed)                                               |
| `gnssBearing`     | Float      | `-10.393` (GPS heading, degrees; can be negative)             |
| `geoLocation`     | String     | `"Home"`: the saved place the vehicle is at (added Dec 2026)  |

`geoLocation` uses the plain `{ timeStamp value }` fragment (verified live 2026-12-13, parked at home). The Parallax topic `dynamics.vehicle.location` carries the same information as an enum (1 unknown, 2 home, 3 work). Upstream also selects `gnssLocation.isAuthorized`, in subscriptions only.

## Battery & Range

| Property                     | Value type | Example                                              |
| ---------------------------- | ---------- | ---------------------------------------------------- |
| `batteryLevel`               | Float      | `48.600002` (%, may have float noise)                |
| `batteryLimit`               | Int        | `85` (%)                                             |
| `batteryCapacity`            | Float      | `143.554993`                                         |
| `batteryCellType`            | String     | `"53g"` (chemistry/cell pack identifier)             |
| `batteryNeedsLfpCalibration` | Int        | `0` (`1` when an LFP 100% calibration charge is due) |
| `distanceToEmpty`            | Int        | `300` (user's distance unit)                         |
| `vehicleMileage`             | Int        | `47393698` (**meters** - divide by 1000 for km)      |
| `powerState`                 | String     | `"sleep"`, `"ready"`, `"go"`                         |
| `timeToEndOfCharge`          | Int        | `45` (minutes, `0` when not charging)                |
| `remoteChargingAvailable`    | Int        | `0` or `1`                                           |
| `rangeThreshold`             | String     | `"vehicle_range_normal"`, `"vehicle_range_low"`      |

## Charging

| Property                          | Value type | Example                                                                                        |
| --------------------------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| `chargerStatus`                   | String     | `"chrgr_sts_not_connected"`, `"chrgr_sts_connected_no_chrg"`, `"chrgr_sts_connected_charging"` |
| `chargerState`                    | String     | `"charging_ready"`, `"charging_active"`, `"charging_stopped"`                                  |
| `chargePortState`                 | String     | `"close"`, `"open"`, `"Locked"`                                                                |
| `chargerDerateStatus`             | String     | `"NONE"` (derate info during charging)                                                         |
| `chargingTimeEstimationValidity`  | String     | `"SNA"` when idle; also `"SNA"` during a live charge on Oct 10, 2026                           |
| `chargingDisabledAC`              | Int        | `0` = AC charging allowed (added Oct 2026)                                                     |
| `chargingDisabledAll`             | Int        | `0` = charging allowed (added Oct 2026)                                                        |
| `closureChargePortDoorNextAction` | String     | `"open_not_available"` (added Oct 2026)                                                        |

## OTA Software

| Property                     | Value type | Example                                                                                                                                                       |
| ---------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `otaCurrentVersion`          | String     | `"2026.03.0"`                                                                                                                                                 |
| `otaCurrentVersionGitHash`   | String     | `"61f1eaca"`                                                                                                                                                  |
| `otaCurrentVersionYear`      | Int        | `2026`                                                                                                                                                        |
| `otaCurrentVersionWeek`      | Int        | `3`                                                                                                                                                           |
| `otaCurrentVersionNumber`    | Int        | `0`                                                                                                                                                           |
| `otaAvailableVersion`        | String     | `"2026.07.0"` - `"0.0.0"` means no update                                                                                                                     |
| `otaAvailableVersionGitHash` | String     | empty string when no update                                                                                                                                   |
| `otaAvailableVersionYear`    | Int        | `0` when no update available                                                                                                                                  |
| `otaAvailableVersionWeek`    | Int        | `0` when no update available                                                                                                                                  |
| `otaAvailableVersionNumber`  | Int        | `0` when no update available                                                                                                                                  |
| `otaStatus`                  | String     | `"Idle"`, `"Available"`, `"Ready_To_Install"`, `"Scheduled_To_Install"`, `"Install_Countdown"`, `"Awaiting_Install"`, `"Installing"`, `"Success"`, `"Failed"` |
| `otaCurrentStatus`           | String     | `"Install_Success"`, install state detail                                                                                                                     |
| `otaInstallReady`            | String     | `"ota_not_available"`, `"Ready"`                                                                                                                              |
| `otaInstallProgress`         | Int        | `0`–`100` (%)                                                                                                                                                 |
| `otaDownloadProgress`        | Int        | `0`–`100` (%)                                                                                                                                                 |
| `otaInstallType`             | String     | `"Convenience"`, `"FOTA"`                                                                                                                                     |
| `otaInstallDuration`         | Int        | minutes; `0` when idle                                                                                                                                        |
| `otaInstallTime`             | Int        | scheduled install time; `0` when idle                                                                                                                         |

## Drive

| Property      | Value type | Example                                                                                                                                                                         |
| ------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `driveMode`   | String     | `"everyday"`, `"sport"`, `"distance"`, `"all_purpose"`, `"winter"`, `"off_road_auto"`, `"off_road_rocks"`, `"off_road_sport_auto"`, `"off_road_sport_drift"`, `"off_road_sand"` |
| `gearStatus`  | String     | `"park"`, `"drive"`, `"reverse"`, `"neutral"`                                                                                                                                   |
| `serviceMode` | String     | `"off"`, `"on"`                                                                                                                                                                 |
| `carWashMode` | String     | `"off"`, `"on"`                                                                                                                                                                 |

## Tires

| Property                            | Value type | Example                               |
| ----------------------------------- | ---------- | ------------------------------------- |
| `tirePressureStatusFrontLeft`       | String     | `"OK"`, `"Low"`, `"Critical"`         |
| `tirePressureStatusFrontRight`      | String     |                                       |
| `tirePressureStatusRearLeft`        | String     |                                       |
| `tirePressureStatusRearRight`       | String     |                                       |
| `tirePressureStatusValidFrontLeft`  | String     | validity flag; `null` when no reading |
| `tirePressureStatusValidFrontRight` | String     |                                       |
| `tirePressureStatusValidRearLeft`   | String     |                                       |
| `tirePressureStatusValidRearRight`  | String     |                                       |

> Note the name: `tirePressureStatusValid*` (with `Status`), **not** `tirePressureValid*` - the latter is rejected.

## Doors

| Property               | Example values            |
| ---------------------- | ------------------------- |
| `doorFrontLeftClosed`  | `"closed"` / `"open"`     |
| `doorFrontRightClosed` |                           |
| `doorRearLeftClosed`   |                           |
| `doorRearRightClosed`  |                           |
| `doorFrontLeftLocked`  | `"locked"` / `"unlocked"` |
| `doorFrontRightLocked` |                           |
| `doorRearLeftLocked`   |                           |
| `doorRearRightLocked`  |                           |

## Closures

| Property                        | Example values                       |
| ------------------------------- | ------------------------------------ |
| `closureFrunkClosed`            | `"closed"` / `"open"`                |
| `closureFrunkLocked`            | `"locked"` / `"unlocked"`            |
| `closureFrunkNextAction`        | `"Open_Allowed"`, `"SNA"`            |
| `closureLiftgateClosed`         |                                      |
| `closureLiftgateLocked`         |                                      |
| `closureLiftgateNextAction`     | `"Open_Allowed"`, `"SNA"`            |
| `closureTailgateClosed`         | `"signal_not_available"` when N/A    |
| `closureTailgateLocked`         |                                      |
| `closureTailgateNextAction`     | `"SNA"` (signal not available)       |
| `closureTonneauClosed`          | `"signal_not_available"` when N/A    |
| `closureTonneauLocked`          |                                      |
| `closureTonneauNextAction`      | `"SNA"`                              |
| `closureSideBinLeftClosed`      | `"closed"`, `"signal_not_available"` |
| `closureSideBinLeftLocked`      | `"locked"` / `"unlocked"`            |
| `closureSideBinRightClosed`     |                                      |
| `closureSideBinRightLocked`     |                                      |
| `closureSideBinLeftNextAction`  | `"SNA"` (added Oct 2026)             |
| `closureSideBinRightNextAction` | `"SNA"` (added Oct 2026)             |

## Windows

| Property                     | Example values                          |
| ---------------------------- | --------------------------------------- |
| `windowFrontLeftClosed`      | `"closed"` / `"open"`                   |
| `windowFrontRightClosed`     |                                         |
| `windowRearLeftClosed`       |                                         |
| `windowRearRightClosed`      |                                         |
| `windowFrontLeftCalibrated`  | `"Calibrated"`                          |
| `windowFrontRightCalibrated` |                                         |
| `windowRearLeftCalibrated`   |                                         |
| `windowRearRightCalibrated`  |                                         |
| `windowsNextAction`          | `"Open_not_available"` (added Oct 2026) |

## Climate

| Property                          | Value type | Example                           |
| --------------------------------- | ---------- | --------------------------------- |
| `cabinClimateInteriorTemperature` | Float      | `19` (actual cabin temp)          |
| `cabinClimateDriverTemperature`   | Float      | `24` (driver setpoint)            |
| `cabinPreconditioningStatus`      | String     | `"undefined"` (= off), `"active"` |
| `cabinPreconditioningType`        | String     | `"NONE"`, `"AWAY"`                |
| `defrostDefogStatus`              | String     | `"Off"`, `"On"`                   |
| `petModeStatus`                   | String     | `"Off"`, `"Disabled"`             |
| `petModeTemperatureStatus`        | String     | `"Default"`                       |

## Seat Heat & Vent

| Property                | Value type | Example                                |
| ----------------------- | ---------- | -------------------------------------- |
| `seatFrontLeftHeat`     | String     | `"Off"`, `"Low"`, `"Medium"`, `"High"` |
| `seatFrontRightHeat`    | String     |                                        |
| `seatRearLeftHeat`      | String     |                                        |
| `seatRearRightHeat`     | String     |                                        |
| `seatThirdRowLeftHeat`  | String     |                                        |
| `seatThirdRowRightHeat` | String     |                                        |
| `seatFrontLeftVent`     | String     | `"Off"`, `"Low"`, `"Medium"`, `"High"` |
| `seatFrontRightVent`    | String     |                                        |
| `steeringWheelHeat`     | String     | `"Off"`, `"On"`                        |

## Security

| Property                      | Value type | Example                                        |
| ----------------------------- | ---------- | ---------------------------------------------- |
| `gearGuardLocked`             | String     | `"locked"` / `"unlocked"`                      |
| `gearGuardVideoStatus`        | String     | `"Enabled"`, `"Disabled"`, `"Engaged"`         |
| `gearGuardVideoMode`          | String     | `"Away_From_Home"`, `"Parked"`, `"Everywhere"` |
| `gearGuardVideoTermsAccepted` | String     | `"true"` / `"false"`                           |
| `alarmSoundStatus`            | String     | `"false"` (not active), `"true"` (active)      |

## Vehicle Health

| Property                           | Value type | Example                       |
| ---------------------------------- | ---------- | ----------------------------- |
| `batteryHvThermalEvent`            | String     | `"off"`                       |
| `batteryHvThermalEventPropagation` | String     | `"nominal"`                   |
| `twelveVoltBatteryHealth`          | String     | `"NORMAL_OPERATION"`          |
| `wiperFluidState`                  | String     | `"normal"`                    |
| `brakeFluidLow`                    | null       | `null` (not triggered)        |
| `limitedAccelCold`                 | Int        | `0` (% limited, `0` = normal) |
| `limitedRegenCold`                 | Int        | `0` (% limited, `0` = normal) |

## Towing

| Property          | Value type | Example                                      |
| ----------------- | ---------- | -------------------------------------------- |
| `trailerStatus`   | String     | `"TRAILER_NOT_PRESENT"`, `"TRAILER_PRESENT"` |
| `rearHitchStatus` | String     | `"NONE"`                                     |

## Hardware Failure Status

`btmOcHardwareFailureStatus` returns `"dtc_not_set"` when healthy (added Oct 2026, in the default set). The others exist but return `null` under normal conditions:

- `btmFfHardwareFailureStatus`
- `btmIcHardwareFailureStatus`
- `btmLfdHardwareFailureStatus`
- `btmRfHardwareFailureStatus`
- `btmRfdHardwareFailureStatus`

## Supported Features Query

`SupportedFeatures` can be queried via `vehicleState(id:).supportedFeatures { name status }`. Returns feature flags like:
`ACTV_USR`, `AUTONOMY_PLUS`, `CAR_WASH_MODE`, `CHARG_PORT_DOOR_COMMAND`, `SMART_CHARG`, `HEATED_SEATS_THIRD`, `LIFTGATE_CMD`, `PET_MODE_LOW_TEMP`, `SCHED_DPRT`, `SCHED_OTA`, `TESLA_NACS`, `TRAILER_STATUS`, `TRIP_PLANNER_TRAILERS`, `WINDOWS_CMD`, etc.

Seen Oct 2026 (2025 R1S): `ACTIVE_TRIP`, `AUTO_VENT`, `CHARG_DATA_PX`, `CHARG_NTW_EA`, `CHARG_NTW_IONNA`, `CHARG_CLEAN_NRG`, `CHARG_TRIP_TARGET`, `CLM_HOLD`, `ENRG_CLD_WTHR`, `ENRG_MONTR_ACTIVE`, `ENRG_MONTR_PARK`, `LIVE_CAM`, `MOTION_CAM`, `VIDEO_DOWNLOADING`, `KEY_PAAK`, `MOBILE_WHEEL_SWAP`, `PIN_KEY_DRIVE`, `PVS_*_CMD` / `PVS_*_ST8`, `RVA`, `SD_CHARG_ENDS_AT`, `TWO_FACTOR_DRIVE`, `VEHICLE_CONNECTIVITY_PARALLAX`.

---

## Live Charging Session (`getLiveSessionHistory`)

`getLiveSessionData` no longer exists (rejected Oct 2026: `Did you mean "getLiveSessionHistory"`). Its fields moved to `getLiveSessionHistory(vehicleId: ID!)`, which now answers on the gateway (the charging endpoint is retired). When not charging, every field is `null` and `chartData` is `[]`. The same all-null shape came back during an active charge on Oct 10, 2026 and again on Dec 13, 2026 (vehicle state: `chargerState: charging_active`, `chargerStatus: chrgr_sts_connected_charging`, home AC charge). 926 of this account's 962 history sessions have no charger data (`vendor`, `isHomeCharger`, `isPublic` all `null`). Not verified: whether the query fills in during a Rivian Adventure Network or other network session.

Record fields (`FloatValueRecord` / `StringValueRecord`) use `{ value updatedAt }`.

| Field                                                                   | Type              | Notes                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `soc`                                                                   | FloatValueRecord  | Battery %                                                                                                                                                                                       |
| `power`                                                                 | FloatValueRecord  | kW                                                                                                                                                                                              |
| `current`                                                               | FloatValueRecord  | Amps                                                                                                                                                                                            |
| `rangeAddedThisSession`                                                 | FloatValueRecord  | unit unverified                                                                                                                                                                                 |
| `currentMiles`                                                          | FloatValueRecord  |                                                                                                                                                                                                 |
| `kilometersChargedPerHour`                                              | FloatValueRecord  |                                                                                                                                                                                                 |
| `totalChargedEnergy`                                                    | FloatValueRecord  | kWh                                                                                                                                                                                             |
| `timeRemaining`                                                         | StringValueRecord | was Float on `getLiveSessionData`                                                                                                                                                               |
| `timeReady`                                                             | StringValueRecord | new                                                                                                                                                                                             |
| `vehicleChargerState`                                                   | StringValueRecord |                                                                                                                                                                                                 |
| `timeElapsed`                                                           | String            |                                                                                                                                                                                                 |
| `startTime`                                                             | scalar            |                                                                                                                                                                                                 |
| `currentPrice`                                                          | scalar            | cost so far                                                                                                                                                                                     |
| `currentCurrency`                                                       | String            |                                                                                                                                                                                                 |
| `isFreeSession`                                                         | Boolean           |                                                                                                                                                                                                 |
| `isRivianCharger`                                                       | Boolean           |                                                                                                                                                                                                 |
| `derateState`                                                           | scalar            | new                                                                                                                                                                                             |
| `transactionId`, `chargerId`, `locationId`, `vehicleId`, `serialNumber` | String            |                                                                                                                                                                                                 |
| `location`                                                              | Location          | `{ id name type city address country postalCode operator { name } coordinates { latitude longitude } }`. Suggestions also list `evses images placesId directions siteLocation owner` (unprobed) |
| `chartData`                                                             | [ChartDataPoint]  | `{ time startTime endTime kw kwh soc miles vehicleChargerMode }`                                                                                                                                |

I have not verified populated values. No session was active during the Oct 2026 probe.

**Live check needed:** record `rangeAddedThisSession` and `timeRemaining` during a session that returns data, next to `distanceToEmpty` and `timeToEndOfCharge` from vehicle state, to confirm their units. Until then `formatChargingSession` prints both with "(unit unconfirmed)".

## Charging History (`getCompletedSessionSummariesV2`)

The v1 `getCompletedSessionSummaries` still validates but returns `[]` (Oct 2026). Use V2:

```graphql
query getCompletedSessionSummariesV2($vehicleId: String!, $pageSize: Int, $searchAfter: String) {
  getCompletedSessionSummariesV2(
    vehicleId: $vehicleId
    pageSize: $pageSize
    searchAfter: $searchAfter
  ) {
    items {
      transactionId
      vehicleId
      vehicleName
      startDateTime
      endDateTime
      totalEnergy
      rangeAdded
      charger {
        name
        type
        vendor
        isPublic
        isHomeCharger
        isRoamingNetwork
        address {
          line1
          city
          state
          country
          postalCode
          coordinates {
            __typename
          }
        }
      }
      order {
        orderId
        currencyCode
        subtotal
        totalCost
        totalDiscount
        totalTaxes
        paidTotal
        lineItems {
          itemDescription
          unitPrice
          volume
          subtotal
          taxTotal
          total
        }
        paymentMethod {
          type
        }
      }
      meta {
        dataSources
      }
    }
    pageInfo {
      nextCursor
      hasNextPage
    }
  }
}
```

- Arguments: `vehicleId: String!` (required), `pageSize: Int` (default 25, max 100; 101 returns `BAD_USER_INPUT Invalid pageSize`), `searchAfter: String` (pass `pageInfo.nextCursor`), `startDate: String`, `endDate: String`. Dates accept `YYYY-MM-DD` or ISO timestamps.
- `totalEnergy` is kWh. `rangeAdded` reads as km (47 for 12.7 kWh on an R1S).
- `charger` is `null` for home sessions. `order` is `null` unless the session was billed. `charger.type` was `"UNKNOWN"` on every public session seen.
- `paymentMethod.card` (`ChargingSessionDetailsOrderPaymentMethodCardV2`) exists. I did not query it.
- History reaches back to delivery: 961 sessions from July 31, 2024 (Oct 2026), 1076 on Dec 13, 2026. The query answers on the gateway.
- Also suggested and unprobed: `taxes tariffId taxCode discounts sku` on `LineItemV2`, and `payer` on `order`.

## Charging Schedule Fields (`chargingSchedules`)

| Field       | Notes                                     |
| ----------- | ----------------------------------------- |
| `startTime` | Minutes from midnight - `1320` = 10:00 PM |
| `duration`  | Minutes - `360` = 6 hours                 |
| `amperage`  | Int                                       |
| `enabled`   | Boolean                                   |
| `weekDays`  | Array of day strings                      |
| `location`  | `{ latitude, longitude }`                 |

---

## Vehicle and User Fields (gateway, verified Oct 2026)

| Field                                                                       | Example                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `Vehicle.actualGeneralAssemblyDate`                                         | `"2024-07-30"`                                                |
| `Vehicle.expectedGeneralAssemblyStartDate`                                  | `null` after build                                            |
| `Vehicle.mobileConfiguration.trimOption`                                    | `{ optionId: "BLD-DR1S", optionName: "R1S Dual" }`            |
| `Vehicle.mobileConfiguration.driveSystemOption`                             | `"Dual-motor AWD"`                                            |
| `Vehicle.mobileConfiguration.exteriorColorOption`                           | `"Glacier White paint"`                                       |
| `Vehicle.mobileConfiguration.interiorColorOption`                           | `"Black Mountain + Dark Ash Wood"`                            |
| `Vehicle.mobileConfiguration.wheelOption`                                   | `'20" All Season'` (not in upstream schema)                   |
| `Vehicle.estimatedRange(startSoc: Float!)`                                  | `491.796` at 80%; same unit as `distanceToEmpty` (unverified) |
| `Vehicle.otaEarlyAccessStatus`                                              | Boolean `false` (not a string)                                |
| `UserVehicle.owner`                                                         | owner user id                                                 |
| `UserVehicle.settings { name { value } }`                                   | vehicle name (on `UserVehicle`; rejected on `Vehicle`)        |
| `User.phones`, `User.pendingInvites`, `User.enrolledPhones`, `User.address` | exist; personal data, not rendered                            |
| `getVehicleMobileImages` / `getVehicleOrderMobileImages`                    | valid; return `[]` (array) with or without args               |

Rejected on `Vehicle`: `settings`, `departureSchedules`, `connectedProducts`, `vas`, `warranty`, `recalls`, `serviceAppointments`, `trimName`, `images`, `mobileImages`.

Rejected `mobileConfiguration` options: `batteryOption`, `batteryPackOption`, `packOption`, `roofOption`, `glassRoofOption`, `seatingOption`, `thirdRowOption`, `towingOption`, `audioOption`, `tireOption`, `autonomyOption`, `modelOption`, `packageOption`, `rangeOption`, `wheelsOption`, `interiorOption`, `exteriorOption`.

Rejected on `User`: `userId`, `locale`, `preferences`, `orders`.

---

## Additional Queries (not yet implemented)

### Confirmed working (verified Oct 2026)

The queries below were verified on the charging endpoint, which Rivian retired in Dec 2026. `bretterer/rivian-python-client` sends `getRegisteredWallboxes` to the gateway. Re-test each on the gateway before use.

**`getRegisteredWallboxes`** (charging endpoint). No parameters. Returns `[]` when none are linked. `WallboxRecord` fields: `wallboxId userId wifiId serialNumber softwareVersion model linked latitude longitude name maxAmps maxVoltage maxPower chargingStatus currentVoltage currentAmps power`.

**`getWallboxStatus`** (charging endpoint). Validates with no arguments. Returns `NOT_FOUND Wallbox not found` without a linked wallbox.

**`getSessionStatusByVehicleId(vehicleId: ID!)`** (charging endpoint). Returns `SessionStartResponse` for the last charge-start job: `id sessionId status chargerId locationId evseId userId errorId authDateTime createdTime lastUpdatedTime location`. Live value: `status: "Accepted"` for an Aug 12, 2026 Rivian Adventure Network session. `getSessionStatus(jobId: ID!)` validates but returns `FORBIDDEN 403: Forbidden`, even for this account's own job id.

**`chargepoint { getStatus { status redirectUrl } }`** (charging endpoint). Returns `status: null` for an account with no ChargePoint link.

**`payment { getPaymentMethods { default card { ... } } }`** (charging endpoint). Returned `[]` for this account. Card fields not queried.

**`cloudConnection` last-sync**: `vehicleState(id:).cloudConnection { lastSync isOnline }` covers the "GetVehicleLastConnection" use case.

### Removed from the charging endpoint (Oct 2026)

`getLiveSessionData` (moved to `getLiveSessionHistory`), `getSessionHistory`, `getWallChargerHistory`, `getNonRivianUserSession` and `getLinkedEmailForRivianId` all return `Cannot query field`.

### Untested (from external docs)

**Gateway endpoint (`/gateway/graphql`):**

- `GetEstimatedRange(soc, driveMode, trailerProfile)`: estimate range (see `Vehicle.estimatedRange` above)
- `planTrip` / `planTripWithMultiStop`: trip planning with charging stops. `planTrip` with the upstream argument shape (`origin`, `destination`, `bearing`, `vehicleId`, `startingSoc`, `startingRangeMeters`) fails gateway validation (Oct 2026). The gateway hides why.
- `places`: place search (Google Places integration)

**Charging endpoint (`/chrg/user/graphql`, retired: 404 HTML for every caller, 2026-12-13):**

- `ChargerDetails(id)`: DC charging station details
- `CheckByRivianId`: linked third-party charging accounts

**Orders endpoint (`/orders/graphql`):** `vehicleOrders`, `searchOrders`, `delivery`, `financeSummary`

**From `bretterer/rivian-python-client` (Dec 2026), untested here:**

- `orders(input: { orderTypes: [PRE_ORDER, VEHICLE] pageInfo: { from: 0 size: 100 } }) { data { id } }` on the gateway lists order ids.
- `order(id: String!) { vehicleId vin items { configuration { ruleset { meta { vehicle version country } } options { optionId optionName optionDetails { visualExterior visualInterior } } } } }` on `/orders/graphql` returns the full build configuration.
- `getVehicleMobileImages` and `getVehicleOrderMobileImages` take `extension` (`png`, `webp`), `resolution` (`@1x`-`@3x`, `hdpi`-`xxxhdpi`) and `version` (`1`, `2`). Our earlier calls without arguments returned `[]`.
- `planTrip2(waypoints:, vehicle:, startingSoc:, ...)` (operation `planTripWithMultiStopV2`) replaces the `planTrip` shape that failed validation.
- `places(params: { query, userLocation, autocomplete })`: Google place search.

---

## Subscriptions (websocket)

Verified live on Oct 9, 2026 (2025 R1S, 2026.31.0, parked) with read-only subscriptions. The topic list and the GNSS field map came from a separate "drive data audit" session, which read bretterer/rivian-python-client and blike/rivianmate (incl. PR #15). The Worker recorder now uses `VehicleState` and `ParallaxMessages` subscriptions (`worker/src/recorder.ts`); this section preserves the dated discovery evidence.

- **URL:** `wss://api.rivian.com/gql-consumer-subscriptions/graphql`, subprotocol `graphql-transport-ws`. No custom headers needed.
- **connection_init:** `{"type":"connection_init","payload":{"client-name":"com.rivian.ios.consumer-apollo-ios","client-version":"1.13.0-1494","dc-cid":"m-ios-<uuid4>","u-sess":"<userSessionToken>"}}` returns `connection_ack`. Then send `{"id":"<uuid>","type":"subscribe","payload":{operationName,query,variables}}`. Data arrives as `next` messages. Each subscription sends its current value at once, then pushes changes.
- **`gnssLocation`:** subscriptions also accept `isAuthorized` (upstream); HTTP does not.
- **Subscription limit:** a second `VehicleState` subscription for the same `vehicleID` can fail with `BAD_REQUEST_ERROR` / `SUBSCRIPTION_LIMIT_EXCEEDED` ("Subscription with given values already exists"). 3 of 10 parallel `VehicleState` subscriptions on one connection succeeded. Put all fields in one `VehicleState` subscription per vehicle. 25 parallel `ParallaxMessages` subscriptions (one topic each) all succeeded.
- **Door locks in the recorder (verified live, 2026-12-13):** the Worker recorder added `doorFrontLeftLocked`, `doorFrontRightLocked`, `doorRearLeftLocked` and `doorRearRightLocked` (`{ timeStamp value }`) to its one `VehicleState` subscription per vehicle (`worker/src/vehicle-state.ts`). They work over HTTP and in the subscription: after the deploy on 2026-12-13 the recorder stored a `lock` row and a `power` row within minutes (2025 R1S, parked, charging). When the server answers that subscription with an `error` message or a `next` with `errors`, the recorder resubscribes with the GPS-only query and writes the reason to `lastError`. A `GRAPHQL_VALIDATION_FAILED` or `BAD_USER_INPUT` code keeps it on GPS only until the Durable Object restarts; other errors retry the lock query on the next connection, at most 3 times in a row. `recorder_status` shows `Lock recording: waiting for the first lock value`, `on` or `off` with the reason. Each fallback, a cleared session and a reconnect after more than 10 minutes of silence write a `state_events` row with value `unknown`, so that time is not counted as locked or unlocked.

### `VehicleState`

`subscription VehicleState($vehicleID: String!) { vehicleState(id: $vehicleID) { ... } }` accepts the HTTP fields plus the subscription-only ones. HTTP rejects the subscription-only fields.

| Subscription-only field                               | Value (Oct 2026)                                       |
| ----------------------------------------------------- | ------------------------------------------------------ |
| `activeDriverName`                                    | `{ timeStamp, value }`, the driver profile name        |
| `chargingDisabledACFaultState`                        | `0`                                                    |
| `chargingTripTargetSoc`                               | `0` (no trip target)                                   |
| `chargingTripTargetMinsRemaining`                     | `65535` (looks like a "not set" value; unverified)     |
| `coldRangeNotification`                               | `"range_normal"`                                       |
| `tirePressureFrontLeft/FrontRight/RearLeft/RearRight` | `null` with `{ timeStamp value }` (validates, no data) |

Upstream also lists `closureChargePortDoorNextAction` and `chargingTimeEstimationValidity` as subscription-only. Both work over HTTP and over the subscription.

### `ParallaxMessages`

`subscription ParallaxMessages($vehicleId: String!, $rvms: [String!]) { parallaxMessages(vehicleId: $vehicleId, rvms: $rvms) { payload timestamp rvm } }`

- `payload` is base64 protobuf. `timestamp` is epoch ms and shows when the vehicle last published that topic (can be weeks old).
- Gate it on the `VEHICLE_CONNECTIVITY_PARALLAX` supported feature (`AVAILABLE` on the R1S).
- Every topic below returned one message right away. "Matches" means the value equals an HTTP `vehicleState` field read at the same time. Those field meanings are inferred, not confirmed by a schema.

| RVM topic                                                | Bytes | Fields seen                                                    | Notes                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ----- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dynamics.vehicle.gnss`                                  | 59    | 1 d, 2 d, 3 d, 5 f, 6 f, 7 f, 8 f, 9 f, 10 varint              | 1 lat, 2 long, 3 altitude m, 4 speed m/s, 5 bearing deg, 6 horizontal error m, 7 vertical error m, 8 speed error m/s, 9 bearing error deg, 10 time (Unix ms, Unix s or GPS ms by vehicle; upstream adds `315964800000 - 18000` to GPS ms) |
| `dynamics.vehicle.odometer`                              | 4     | 1 varint = `59059`                                             | km; matches `vehicleMileage` 59059421 m                                                                                                                                                                                                   |
| `dynamics.tires.state`                                   | 98    | 1 varint, 2 × 4 nested (22 bytes each)                         | 1 TPMS monitor status; per tire: 1 position (1 FL..4 RR), 2 status (1 normal, 2 hard, 3 soft, 4 puncture), 3 pressure bar (d), 4 validity (unconfirmed: 1 on fresh data), 5 epoch ms (upstream)                                           |
| `vehicle.power.state`                                    | 2     | 1 varint = `3`                                                 | 1 sleep, 2 standby, 3 ready, 4 go; matches `powerState` `"ready"`                                                                                                                                                                         |
| `navigation.navigation_service.trip_info`                | 0     | empty                                                          | no active navigation                                                                                                                                                                                                                      |
| `navigation.navigation_service.trip_progress`            | 73    | 1 bytes, 2 bytes, 4 d = 57, 5 d = 9, 6 bytes                   | 1 next-stop ETA, 2 destination ETA, 4 leg meters left, 5 leg seconds left, 6 GPS fix; stale after navigation ends (upstream)                                                                                                              |
| `body.closures.states`                                   | 133   | 16 × nested field 1                                            | per closure: 1 id (1-4 doors, 5 frunk, 6 tailgate, 7 liftgate, 8-9 side bins, 10 charge port, 11 tonneau, 12-16 windows), 2 state (1 open, 2 closed, 3 ajar), 3 open %, 4 fault (upstream)                                                |
| `body.locks.states`                                      | 66    | 11 × nested field 1                                            | per lock: 1 id (same as closures, plus 11 trunk security, 12 console, 13 glove box, 14 Gear Guard cable, 15 tonneau), 2 state (1 locked, 2 unlocked, 3 partial), 3 fault (upstream)                                                       |
| `comfort.cabin.cabin_preconditioning_status`             | 0     | empty                                                          | preconditioning off                                                                                                                                                                                                                       |
| `comfort.cabin.cabin_temperatures`                       | 10    | 3 f = 24, 4 f = 22                                             | 3 interior °C, 4 driver setpoint °C (upstream; the reverse of the earlier guess); 2 exterior °C when sent                                                                                                                                 |
| `comfort.cabin.defrost_defog_status`                     | 2     | 1 varint = `4`                                                 | 1 defog, 2 defrost, 3 both, 4 off (upstream)                                                                                                                                                                                              |
| `energy.high_voltage.battery_state`                      | 22    | 1 nested (18), 3 empty                                         | nested: 1 SoC % (d), 2 pack capacity kWh (d); no nested field 3. Outer 2 cell temps °C, 3 thermal event, 4 power output, 5 LFP calibration, 6 BMS state (upstream)                                                                        |
| `energy.high_voltage.battery_characteristics`            | 10    | 5 f = 142.235, 6 f = 141.6                                     | 5 usable kWh, matches `batteryCapacity`; 6 max kWh; 1-4 chemistry, cell, module and pack enums (upstream)                                                                                                                                 |
| `energy_edge_compute.graphs.charging_graph_global`       | 574   | 23 × nested field 1                                            | segments: 1 SoC, 2 kW, 3-4 epoch ms, 5 validity, 6 state, 7 historical or predictive; about once a minute (upstream)                                                                                                                      |
| `energy_edge_compute.graphs.charge_session_breakdown`    | 25    | 1 f = 0.9, 2 f = 0.7, 5 f = 0.2, 6 = 43, 8 = 2, 12 = 1, 13 = 1 | 1 total kWh = 2 pack + 3 thermal + 4 outlets + 5 system; 6 active minutes; 7 minutes left; 8 range km; 9 kW; 10 range km/h; 11 cost; 12 free; 13 charging state                                                                           |
| `energy_edge_compute.graphs.cold_weather_soc`            | 2     | 1 varint = `34`                                                | 1 green SoC %, 2 blue SoC %, 3 cold range impact km (upstream)                                                                                                                                                                            |
| `energy_edge_compute.graphs.parked_energy_distributions` | 94    | 3 nested                                                       | last 24 h, last 8 h, last park: total, thermal, outlets, system and Gear Guard kWh, the same as km, duration min (upstream)                                                                                                               |
| `charging.session.status`                                | 4     | 1 = 1, 2 = 1                                                   | 1 connection (1 disconnected, 2 connected, 4 V2L), 2 charging state (see below), 3 EVSE type                                                                                                                                              |
| `charging.session.time_estimation`                       | 0     | empty                                                          | not charging. While charging: 1 validity enum, 2 minutes to the charge limit                                                                                                                                                              |
| `charging.session.trip_target`                           | 4     | 2 varint = `65535`                                             | trip target SoC %, `65535` when not set                                                                                                                                                                                                   |
| `charging.session.soc_slider`                            | 2     | 1 varint = `85`                                                | charge limit % (upstream)                                                                                                                                                                                                                 |
| `charging.session.notification`                          | 2     | 1 = 1                                                          | 1 unexpected stop reason (raw), 2 derate status, 3 fault chime (upstream)                                                                                                                                                                 |
| `charging.session.remote_command`                        | 2     | 1 = 1                                                          | whether "charge now" can start a held charge (0 SNA, 1 false, 2 true); subscribing sends nothing                                                                                                                                          |
| `charging.schedule.time_window`                          | 0     | empty                                                          |                                                                                                                                                                                                                                           |
| `vehicle.network.state`                                  | 77    | 1 = 2, 2 × 4 nested, 3 = 2, 4 bytes, 5 bytes                   | 1 active interface (1 Wi-Fi, 2 cellular), 2 routes, 3 connectivity level, 4 Wi-Fi, 5 cellular (signal dBm) (upstream)                                                                                                                     |

Rows marked "(upstream)" take their meaning from the proto files in `bretterer/rivian-python-client` (`src/rivian/parallax/proto`, read 2026-12-13); they are not checked against this vehicle.

**Checked against payloads the recorder stored in D1 (2026-12-13, 2025 R1S, 2026.41.0):**

- `charging.session.time_estimation` field 2 is **minutes**, not seconds. The live value was 751-764 while charging at 1.4 kW from 60% to a 70% limit (about 10 h of charging left). Field 7 of the session breakdown read 760 in the same minute. A Level 1 sample read 3,160 (53 h). Field 1 is a validity enum, not a time. Rows stored before 2026-12-13 name it `timeToEndOfChargeS`; new rows use `timeToEndOfChargeMin`. Both hold minutes.
- `charge_session_breakdown` field 10 is the **range rate in km/h**, not power. 49 stored rows had no field 9 and took field 10 as `powerKw`; 46 of them had `chargingState` 1, 2 or 8 (not charging). Power and totals also persist after a charge stops. Readers count power only while field 13 is 3 (`chargingPowerKw` in `worker/src/parked.ts`).
- `energy.high_voltage.battery_state` nested field 3 does not exist: none of 10,337 stored payloads had it. The nested message is two doubles (18 bytes); the trailing bytes are an empty outer field 3.
- Charging state values seen in `charging.session.status` field 2: 1 ready, 2 connecting, 3 active, 4 complete, 5 scheduled, 6 vehicle error, 8 user stopped, 17 waiting on charger, 18 charger not ready. Upstream lists 1-25. Field 1 was 1 (disconnected) or 2 (connected).

### Parallax topics recorded in `topic_samples`

Upstream (`bretterer/rivian-python-client`, `src/rivian/parallax`, read 2026-12-13) registers 75 read decoders and 19 command topics. The Worker recorder stores all 75 read topics (`worker/src/topics.ts`):

- 68 have their own `ParallaxMessages` subscription with id `px:<rvm>:<vehicleId>` (`TOPIC_RVMS`).
- 3 arrive on the main subscription and are copied into `topic_samples`: `dynamics.vehicle.gnss` (at most one row per 5 minutes), `dynamics.vehicle.odometer` and `vehicle.power.state`. Drives, odometer and power events still come from the same messages.
- 4 charging topics stay in `charge_samples`, which holds their raw payload and decoded data: `charging.session.status`, `charging.session.time_estimation`, `energy.high_voltage.battery_state`, `energy_edge_compute.graphs.charge_session_breakdown`.

No topic is subscribed twice. `ALL_TOPICS` lists the 75; `tableFor(rvm)` names the table. `topic_samples` stores each change raw (`payload`, base64) and decodes only the live-confirmed fields below into `data`.

A row is stored when the payload differs from the last stored row and lies at least the topic's `minMs` away, in either direction. Some topics send one message per item with its own timestamp: `device_table.vas_keyper.devices` sends one per key. The primary key drops replays, and a replay uses none of the hourly budget of 120 rows.

**The 46 topics recorded before 2026-12-13:** `charging.session.{power,notification,remote_command,soc_slider,trip_target}`, `charging.energy.state` (4 kW, plus charging and charger states when the plug state changes), `charging.schedule.time_window`, `charging.smart_charging.{settings,smart_charging_info}`, `dynamics.vehicle.{range,efficiency,mass_estimate,gear,drive_mode,location}`, `dynamics.brakes.fluid_level`, `dynamics.tires.state`, `energy.low_voltage.battery_state` (1 health: 1 normal, 2 low), `energy.high_voltage.battery_characteristics`, `energy_edge_compute.graphs.{charging_graph_global,parked_energy_distributions,cold_weather_soc}`, `comfort.cabin.{cabin_temperatures,hvac_settings_status,climate_hold_status,climate_hold_setting,pet_mode_status,seat_conditioning_status,cabin_ventilation_setting,cabin_preconditioning_status,defrost_defog_status}`, `comfort.user_modes.state`, `body.{trailer.state,wipers.fluid_level,closures.states,locks.states,windows.states}`, `vehicle.profiles.active_user`, `vehicle.wheels.vehicle_wheels` (tire odometer m), `ota.{deployment.state,user_schedule.ota_config,ota_state.vehicle_ota_state}`, `departure.schedule.schedule`, `security.{alarm.state,video_monitoring.state}`, `parallax.wakeup.heartbeat`.

**Added 2026-12-13 (22):** `geofence.geofence_service.favoriteGeofences` (saved place names or street addresses), `security.access.{immobilizer_state,passive_entry_debug,vas_fault,btm,passive_entry}`, `navigation.navigation_service.{trip_info,trip_progress}` (destinations, routes and live position), `device_table.vas_keyper.devices` (every driver's keys, with credential material), `vehicle.network.state`, `vehicle.setting.network` (Wi-Fi name and MAC addresses), `gearguard_streaming.privacy.{gearguard_streaming_in_vehicle_consent,gearguard_streaming_daily_limit}`, `user_passcodes.passcode_types.drive_auth`, `vehicle_access.passive_entry.passive_entry`, `vehicle_access.state.passive_entry`, `holiday_celebration.car_costume.{holiday_celebration_enabled,settings,state}`, `holiday_celebration.mobile_vehicle_settings.halloween_celebration_settings`, `secure_file_transfer.pet_snapshot.secure_file`, `charging.smart_charging.weighted_charging_forecast`. Plus the 3 copied from the main subscription.

**Decoding.** The topic tools decode `topic_samples` rows at read time. `worker/proto/` holds the 19 read protos from upstream (MIT). `vlt run gen:topic-schemas` turns them into `worker/src/topic-schemas.ts`, a field table per topic. `worker/src/topic-decode.ts` walks `readFields` with it. Each sample gets labeled outputs:

- `confirmed`: values checked against live payloads, with units in the key (`decodeTopic`, `decodeCharging`, `decodeGnss`, power, odometer), or null.
- `fields`: every field under its upstream proto name, with the unit appended to the key, short enum labels and ISO UTC times (`worker/src/topic-present.ts`, units and notes in `worker/src/topic-meta.ts`). That is upstream meaning, not verified here. A field without a schema entry, or sent with another wire type, shows as `unknown_<n>`.
- `field_notes`: each field upstream does not describe, or whose meaning is unconfirmed, by its path.
- `upstream_fields`: the raw upstream decode, only with `include_payload`.

**Metrics.** `worker/src/metrics.ts` decodes the 33 metrics below into the D1 `metrics` table: live after each new `topic_samples` row, and by an alarm backfill from `topic_samples` when `METRICS_VERSION` changes or a metric write fails. The metric `ts` is the topic row's `ts`, except for `parked_energy_distributions`: its rows sit at the start of their 10-minute bucket and hold the latest topic row in it. The charging metrics have no rows of their own; the `metric_values` view and the metric tools read them from `charge_samples`. `confirmed` means checked against a live payload; `upstream` means the field name and unit come from upstream only.

| Metric                          | Unit  | Topic                                                    | Source    | Read from        |
| ------------------------------- | ----- | -------------------------------------------------------- | --------- | ---------------- |
| `range_km`                      | km    | `dynamics.vehicle.range`                                 | confirmed | `metrics`        |
| `charging_power_kw`             | kW    | `charging.session.power`                                 | confirmed | `metrics`        |
| `efficiency_wh_per_km`          | Wh/km | `dynamics.vehicle.efficiency`                            | confirmed | `metrics`        |
| `vehicle_mass_kg`               | kg    | `dynamics.vehicle.mass_estimate`                         | confirmed | `metrics`        |
| `tire_fl_bar`                   | bar   | `dynamics.tires.state`                                   | confirmed | `metrics`        |
| `tire_fr_bar`                   | bar   | `dynamics.tires.state`                                   | confirmed | `metrics`        |
| `tire_rl_bar`                   | bar   | `dynamics.tires.state`                                   | confirmed | `metrics`        |
| `tire_rr_bar`                   | bar   | `dynamics.tires.state`                                   | confirmed | `metrics`        |
| `cabin_c`                       | °C    | `comfort.cabin.cabin_temperatures`                       | confirmed | `metrics`        |
| `cabin_setpoint_c`              | °C    | `comfort.cabin.cabin_temperatures`                       | confirmed | `metrics`        |
| `outside_c`                     | °C    | `comfort.cabin.cabin_temperatures`                       | upstream  | `metrics`        |
| `charge_limit_pct`              | %     | `charging.session.soc_slider`                            | confirmed | `metrics`        |
| `usable_capacity_kwh`           | kWh   | `energy.high_voltage.battery_characteristics`            | confirmed | `metrics`        |
| `max_capacity_kwh`              | kWh   | `energy.high_voltage.battery_characteristics`            | upstream  | `metrics`        |
| `odometer_km`                   | km    | `dynamics.vehicle.odometer`                              | confirmed | `metrics`        |
| `location`                      | -     | `dynamics.vehicle.location`                              | confirmed | `metrics`        |
| `gear`                          | -     | `dynamics.vehicle.gear`                                  | confirmed | `metrics`        |
| `parked_24h_kwh`                | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_24h_thermal_kwh`        | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_24h_outlets_kwh`        | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_24h_system_kwh`         | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_24h_gear_guard_kwh`     | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | upstream  | `metrics`        |
| `parked_session_kwh`            | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_session_thermal_kwh`    | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_session_outlets_kwh`    | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_session_system_kwh`     | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed | `metrics`        |
| `parked_session_gear_guard_kwh` | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | upstream  | `metrics`        |
| `parked_session_min`            | min   | `energy_edge_compute.graphs.parked_energy_distributions` | upstream  | `metrics`        |
| `soc_pct`                       | %     | `energy.high_voltage.battery_state`                      | confirmed | `charge_samples` |
| `pack_capacity_kwh`             | kWh   | `energy.high_voltage.battery_state`                      | confirmed | `charge_samples` |
| `charge_session_kwh`            | kWh   | `energy_edge_compute.graphs.charge_session_breakdown`    | confirmed | `charge_samples` |
| `minutes_to_charge_limit`       | min   | `charging.session.time_estimation`                       | confirmed | `charge_samples` |
| `charging_state`                | -     | `charging.session.status`                                | confirmed | `charge_samples` |

Key credential bytes in `device_table.vas_keyper.devices` (fields named `credential`, `spake`, `salt`, and `SignedCloud.payload`) show as `"<N bytes>"` unless a tool call sets `include_payload`. Varints above 2^53 keep their exact digits as a string.

**Live values, 2026-12-13 (2025 R1S, 2026.41.0, parked at home, charging at 1.4 kW):**

- `dynamics.vehicle.range` field 1: 355 km distance to empty. Upstream: 2 threshold, 3 cold impact.
- `dynamics.vehicle.efficiency` field 1: 237 Wh/km. Field 3 is a history of the last 10 values (upstream).
- `dynamics.vehicle.mass_estimate` field 1: 3160 kg.
- `dynamics.vehicle.location` field 1: 2, home (1 unknown, 2 home, 3 work).
- `dynamics.vehicle.gear` field 1: 1, park.
- `comfort.cabin.cabin_temperatures` fields 3 and 4: 13 °C interior, 24 °C setpoint.
- `dynamics.tires.state` nested field 2, pressure field 3: 3.15, 3.2, 3.17 and 3.2 bar. Validity field 4 read 1 on fresh data, and upstream calls 1 invalid, so its meaning is unconfirmed and it is not decoded.
- `charging.session.power` field 1: 1.4 kW (float). Live it sent one message in 60 s at a steady 1.4 kW, so it sends on change. Not resent as 0 when a charge completes, so gate it on `charging.session.status`.
- `charging.session.soc_slider` field 1: 70, the charge limit %.
- `energy_edge_compute.graphs.charge_session_breakdown` field 7: 740 minutes left; field 10: 4 km/h range rate.

**Silent live in the first spike (no message after subscribe, 2026-12-13):** `charging.smart_charging.settings`, `charging.smart_charging.smart_charging_info`, `body.windows.states`, `security.access.immobilizer_state`.

**Second spike (2026-12-13):** the 22 topics added to the recorder, plus GNSS and odometer. Bytes are the size of the last message; 0 is an empty message.

| RVM topic                                                                    | Messages | Bytes (last message) |
| ---------------------------------------------------------------------------- | -------- | -------------------- |
| `geofence.geofence_service.favoriteGeofences`                                | 1        | 47                   |
| `security.access.immobilizer_state`                                          | 0        | -                    |
| `security.access.passive_entry_debug`                                        | 1        | 4                    |
| `security.access.vas_fault`                                                  | 1        | 4                    |
| `security.access.btm`                                                        | 1        | 0                    |
| `security.access.passive_entry`                                              | 1        | 2                    |
| `navigation.navigation_service.trip_info`                                    | 1        | 0                    |
| `navigation.navigation_service.trip_progress`                                | 1        | 73                   |
| `device_table.vas_keyper.devices`                                            | 2        | 330                  |
| `vehicle.network.state`                                                      | 2        | 98                   |
| `vehicle.setting.network`                                                    | 1        | 158                  |
| `gearguard_streaming.privacy.gearguard_streaming_in_vehicle_consent`         | 2        | 2                    |
| `gearguard_streaming.privacy.gearguard_streaming_daily_limit`                | 1        | 8                    |
| `user_passcodes.passcode_types.drive_auth`                                   | 2        | 0                    |
| `vehicle_access.passive_entry.passive_entry`                                 | 0        | -                    |
| `vehicle_access.state.passive_entry`                                         | 1        | 0                    |
| `holiday_celebration.car_costume.holiday_celebration_enabled`                | 1        | 0                    |
| `holiday_celebration.car_costume.settings`                                   | 1        | 16                   |
| `holiday_celebration.car_costume.state`                                      | 1        | 8                    |
| `holiday_celebration.mobile_vehicle_settings.halloween_celebration_settings` | 2        | 24                   |
| `secure_file_transfer.pet_snapshot.secure_file`                              | 0        | -                    |
| `charging.smart_charging.weighted_charging_forecast`                         | 0        | -                    |
| `dynamics.vehicle.gnss`                                                      | 1        | 58                   |
| `dynamics.vehicle.odometer`                                                  | 1        | 4                    |

Four topics sent nothing: `security.access.immobilizer_state`, `vehicle_access.passive_entry.passive_entry`, `secure_file_transfer.pet_snapshot.secure_file` and `charging.smart_charging.weighted_charging_forecast`. The recorder subscribes to them anyway.

Command topics (never subscribe or send): `body.locks.lock`, `body.locks.unlock`, `body.closures.open`, `body.closures.close`, `charging.energy.start_charging`, `charging.energy.stop_charging`, `charging.energy.set_charge_limit`, `comfort.cabin.set_*`, `comfort.cabin.enable_preconditioning`, `comfort.cabin.disable_preconditioning`, `security.alarm.enable_panic`, `security.alarm.disable_panic`, `security.video_monitoring.start_live_streaming`, `security.video_monitoring.enable_video_monitoring`, `security.video_monitoring.disable_video_monitoring`, `c2v_navigation.trip_copilot.updated_trip`. `charging.energy.state` and `security.video_monitoring.state` are read topics.

**`energy.high_voltage.battery_state` field 2 is pack capacity, not stored energy.** It reads about 139 kWh at any charge level in recorded data. The recorder stores it in `charge_samples.data` under the key `packEnergyKwh`; the key stays for existing rows, and code reads it as `packCapacityKwh`. `stats.ts` multiplies an SoC change by it to get energy.

### `chargingSession` and `vehicleDepartureSchedules`

Both return data (bodies from rivianmate `server/src/rivian/graphql.ts`).

- `subscription chargingSession($vehicleID: String!) { chargingSession(vehicleId: $vehicleID) { chartData { soc powerKW startTime endTime timeEstimationValidityStatus vehicleChargerState } liveData { powerKW kilometersChargedPerHour rangeAddedThisSession totalChargedEnergy timeElapsed timeRemaining price currency isFreeSession vehicleChargerState startTime } } }`. When not charging, it returns `chartData: []` and all-null `liveData`. It returned the same during the active charge on Oct 10, 2026, with no update within 25 s.
- `subscription vehicleDepartureSchedules($vehicleID: String!) { vehicleDepartureSchedules(vehicleId: $vehicleID) { id name isEnabled occurrence { __typename ... on RepeatsWeekly { days startsAtMin } } departureSettings { comfortSettings { surfaceHeatVentLevels { frontLeftSeat frontRightSeat } cabinTempCelsius frontDefogDefrost } } } }`. Returns the saved departure schedules, for example `{ name: "Schedule 1", isEnabled: false, occurrence: { days: [Mon..Fri], startsAtMin: 735 }, ... cabinTempCelsius: 23 }`. HTTP rejects `Vehicle.departureSchedules`, so this subscription is the only read path found.

### Drive and trip history

- No server-side drive history query is known.
- Rejected on the gateway without arguments: `getTrips`, `trips`, `tripHistory`, `driveHistory`, `getDrives`, `drives`, `getTripSummaries`, `tripSummaries`, `getDriveSessions`. A field that needs arguments would also fail that probe.
- `getSavedTrips` is valid and returns `[]` (trip planning).
- Third-party tools build drive logs by staying subscribed.
- RivianMate issue #14: on a 2027 R2 (2026.31.40), `gnssLocation` and `activeDriverName` fail validation over the subscription. On the R1S, both validate, so that failure is specific to the R2 or its firmware.

---

## Fields and queries rejected in testing

These probes returned `GRAPHQL_VALIDATION_FAILED`. Do not add them without verifying a working query:

**Vehicle state:** `vehicleSpeed`, `suspensionLevel`, `rideHeight`, `kineticRoll`, `pitchAngle`, `batteryAuxLevel`, `chargerVoltage`, `chargerCurrent`, `regenBrakingMode`, `odometer`, `tripMileage`, `towMode`, `campMode`, `differentialLockFront/Rear`, `seatVentFrontLeft/Right` (wrong name - use `seatFrontLeftVent`), `tirePressureFrontLeft` (wrong - use `tirePressureStatusFrontLeft`), `tirePressureValidFrontLeft/Right/RearLeft/Right`, `doorFrontLeft/Right/RearLeft/RightNextAction`

**Gateway queries:** `planTrip` (via our query format - may need different operation name), `getNearbyChargingSites`, `getVehicleImages` (rejected in our tests), `getVehicleWarranty`, `getUserNotifications`, `getVehicleOrderStatus`

**Charging queries:** `getChargingSiteDetails`, `getActiveChargingSession`, `getPricingInfo`, `getChargerSummary`, `getNearbyChargingStations`, `getRoamingChargingNetworks`

**Probed July 2026, rejected (vehicle state):** `seatRearLeftVent`, `seatRearRightVent`, `seatThirdRowLeftVent`, `seatThirdRowRightVent` (only `seatFrontLeftVent`/`seatFrontRightVent` exist), `gnssHorizontalAccuracy`, `gnssVerticalAccuracy`, `batteryLevelRaw`, `usableBatteryLevel`, `stateOfChargeLimit`, `chargerCablePresent`, `chargePortNextAction`, `driveModeEndTime`, `windowFrontLeftNextAction`, `windowCalibrationStatus`, `gearGuardAlarmStatus`, `tirePressureFrontLeftValid`, `brakePadWearFrontLeft`, `currentAddress`, `nextChargeTarget`, `lifetimeEnergyUsed`, `chargeEndReason`, `chargerType`, `acChargingPower`, `dcChargingPower`, `batteryHeatingStatus`, `preconditioningStatus`, `thermalWarning`, `centerDisplayStatus`, `driverPresence`, `liftgateNextAction` (use `closureLiftgateNextAction`), `estimatedTimeToEndOfCharge` (use `timeToEndOfCharge`)

**Probed Oct 2026, rejected (vehicle state, HTTP):** `chargingDisabledACFaultState`, `chargingTripTargetMinsRemaining`, `chargingTripTargetSoc`, `coldRangeNotification`, `activeDriverName`, `tirePressureFrontLeft` (these are subscription-only upstream), `tirePressureFrontLeftBar/Psi/Kpa`, `chargeTargetSoc`, `chargingMode`, `chargePortDoorState`, `closureChargePortDoorClosed/Locked`, `cabinClimateExteriorTemperature`, `cabinClimatePassengerTemperature`, `exteriorTemperature`, `ambientTemperature`, `outsideTemperature`, `batteryTemperature`, `batteryHvTemperature`, `batteryStateOfHealth`, `batteryHealth`, `batteryDegradation`, `rangeEstimate`, `gearGuardLiveStatus`, `gearGuardAutoRecord`, `autonomyStatus`, `driverAssistStatus`, `highwayAssistStatus`, `softwareUpdateStatus`, `sentryMode`, `campModeStatus`, `kneelStatus`, `suspensionHeight`, `rideHeightStatus`, `speed`, `odometerKm`, `chargeLimit`, `batteryLimitMax`, `departureTime`, `departureScheduleStatus`, `preconditioningTargetTemperature`, `cabinClimateTargetTemperature`, `seatSecondRowLeftHeat/RightHeat`, `steeringWheelHeatLevel`, `windowsCalibrated`, `sunroofStatus`, `sunshadeStatus`, `closureSunroofClosed`, `closureGearTunnelLeftClosed/RightClosed`, `lowBeamStatus`, `headlightStatus`, `hornStatus`, `keyFobPresent`, `phoneKeyPresent`, `driverDoorAjar`, `tpmsStatus`, `chargingSessionId`, `plugStatus`, `chargerPlugType`, `evseType`, `acChargeCurrent`, `dcChargePower`, `chargePower`, `chargerPower`, `chargingPower`, `chargingRate`, `chargingSpeed`

**Probed Oct 2026, rejected (charging `Query`):** about 400 `get/list/fetch/search` + noun combinations (sessions, sites, stations, pricing, tariffs, invoices, receipts, roaming, plug-and-charge, credits, subscriptions). Those probes found only the queries listed in this document.

---

## Rivian Assistant (probed Oct 2026, not on the consumer API)

Rivian announced Rivian Assistant on 2026-05-12 as an in-car voice assistant ("Hey Rivian" or the left steering-wheel button), for Connect+ on Gen 1, Gen 2 and R2. It runs on Rivian's own "Unified Intelligence" stack. Source: https://rivian.com/stories/software-update-hey-rivian-assistant-connect-ai-2026 (not independently verified).

Four read-only probe rounds found no assistant, chat, conversation, or intelligence surface on the consumer GraphQL HTTP API. Subscriptions were not probed for assistant topics. Do not re-run blind name-guessing; capture the app or car traffic instead.

**Probe conditions:**

- Introspection is disabled on every reachable endpoint (`__schema` / `__type` return `GRAPHQL_VALIDATION_FAILED`).
- The gateway gives no "did you mean" suggestions. A misspelled field returns a generic `GRAPHQL_VALIDATION_FAILED`. Name-hint discovery does not work here.
- The gateway hides field-level detail: `{ currentUser { <missing> } }` returns the same generic error for a real-but-needs-subselection field and a nonexistent one. Only object fields can be told apart, by whether a subselection changes the error.

**Endpoint paths on `rivian.com/api/gql/` (POST `{ __typename }`):**

- Exist (200, `Query`): `gateway`, `orders`, `content`. `chrg/user` returned 200 until late 2026 and 404 HTML since; `getCompletedSessionSummariesV2` and `getLiveSessionHistory` pass gateway validation (2026-12-13).
- Does not exist (404 marketing HTML, same as a bogus control): `trips`, and every assistant-style name tried (`assistant`, `ai`, `chat`, `rai`, `intelligence`, `conversation`, `conversations`, `ria`, `assistant/user`, `ai/user`, `support`, `service`, `notifications`).
- Inconclusive: `t2d` returned a 503 nginx page, likely a transient outage. Retry later.

**Fields:**

- `currentUser.settings` exists and exposes `distanceUnit`, `temperatureUnit` and `pressureUnit` (see the top of this file). The probe reported its type as `UserSettingsMap`; no other source in this repo confirms that name. Assistant subfields were not probed. It is the most plausible place for an assistant settings toggle on the consumer API.
- Confirmed absent on the `orders` root (its errors name the field): `assistant`, `intelligence`, `aiAssistant`.
- Inconclusive on the gateway `currentUser` (generic error, same as control): `preferences`, `assistant`, `assistantSettings`, `intelligence`, `intelligenceSettings`, `rivianIntelligence`, `aiSettings`, `aiPreferences`, `memory`, `voiceAssistant`, `features`, `enrolledFeatures`, `featureFlags`.
- Inconclusive on the `content` root (error "Invalid request.", no field detail): `assistant`, `intelligence`, `aiAssistant`, `faq`, `article`, `support`.

**Subscriptions:** not probed for assistant topics. One probe opened the same websocket (`wss://api.rivian.com/gql-consumer-subscriptions/graphql`) and `connection_init` was closed with `4400 Bad request`. That payload is not recorded here. The working `connection_init` payload (`client-name`, `client-version`, `dc-cid`, `u-sess`) is in "Subscriptions (websocket)" above and `worker/src/recorder.ts`. No subscribe was sent.

**Open question not answerable from the API:** whether the assistant transcribes speech in the car and sends text, or streams raw audio to a backend. Resolve it by capturing the Rivian app and car traffic (e.g. mitmproxy) while using an assistant feature.
