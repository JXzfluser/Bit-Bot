///|
#derive(Eq, Debug)
pub(all) enum Trigger {
  Cron(expr~ : String)
  Event(name~ : String)
  Manual
  Interval(seconds~ : Int32)
}

///|
pub extend Trigger with Eq::{not_equal, equal}

///|
pub extend Trigger with Debug::{to_repr}

///|
#derive(Eq, Debug)
pub(all) struct Schedule {
  trigger : Trigger
  timezone : String
  enabled : Bool
}

///|
pub extend Schedule with Eq::{not_equal, equal}

///|
pub extend Schedule with Debug::{to_repr}

///|
#derive(Eq, Debug)
pub(all) enum LifecycleState {
  Draft
  Active
  Paused
  Retired
}

///|
pub extend LifecycleState with Eq::{not_equal, equal}

///|
pub extend LifecycleState with Debug::{to_repr}

///|
#derive(Eq, Debug)
pub(all) struct Lifecycle {
  mut state : LifecycleState
  last_run_ms : Int64?
  run_count : Int32
}

///|
pub extend Lifecycle with Eq::{not_equal, equal}

///|
pub extend Lifecycle with Debug::{to_repr}

///|
pub fn Lifecycle::new() -> Lifecycle {
  { state: Draft, last_run_ms: None, run_count: 0, }
}

///|
pub fn Lifecycle::activate(self : Lifecycle) -> Unit {
  self.state = Active
}

///|
#derive(Eq, Debug)
pub(all) struct Routine {
  id : String
  title : String
  schedule : Schedule
  lifecycle : Lifecycle
  skill_ref : String?
}

///|
pub extend Routine with Eq::{not_equal, equal}

///|
pub extend Routine with Debug::{to_repr}

///|
pub fn Routine::is_runnable(self : Routine) -> Bool {
  self.schedule.enabled && self.lifecycle.state == Active
}
