/// The five questions to offer, by role.
///
/// Discovery, not decoration. A rep who does not know what the agent can do
/// types something vague, gets a vague answer, and concludes it is useless —
/// which is exactly the loop the first field test fell into.
///
/// Every starter here is chosen to route **deterministically**: each matches a
/// keyword rule, so tapping one always produces a real answer instantly, with no
/// model involved. That matters most for the rep who has not installed a model
/// yet — the person most in need of a way in would otherwise tap a suggestion
/// and be told the AI is unavailable.
///
/// Five, because a sixth pushes the conversation off the first screen.
library;

/// Questions a field rep is offered.
const List<String> kRepStarters = [
  'How many visits did I make today?',
  'Which doctors have not been visited this month?',
  'What is my plan today?',
  'Do I have samples left?',
  'Is everything synced?',
];

/// Questions a manager or head is offered.
///
/// About the team, not about the manager.
///
/// This list used to be padded with personal questions — "how many visits did I
/// make this week" — not because a manager wants to know, but because the device
/// could not answer anything else. It held its own visits and the approval queue
/// and nothing about anyone else's day, so a manager's most natural question had
/// no tool behind it. Now that `/team/status` is wired, the list is the questions
/// a manager actually opens the app to ask.
const List<String> kManagerStarters = [
  'How is my team doing today?',
  'What is waiting for my approval?',
  'Which doctors has my team not visited?',
  'Who has not started today?',
  'Is everything synced?',
];

/// Questions an admin or owner is offered.
///
/// Deliberately excludes the field-work questions. An admin's device holds no
/// plan and no visits of its own, so offering "what is my plan today" would
/// suggest the agent is broken on the first tap — the answer is correct, but a
/// suggested question that returns nothing reads as a failed feature.
///
/// The same reasoning now works in the other direction: these all reach the
/// server, so an admin whose handset has cached nothing still gets real figures
/// rather than five honest refusals in a row.
const List<String> kExecutiveStarters = [
  'How is my team doing today?',
  'What is waiting for my approval?',
  'Which doctors has my team not visited?',
  'What stock is expiring soon?',
  'Is everything synced?',
];

/// The starters for a role.
List<String> startersForRole(String role) => switch (role.toLowerCase()) {
      'mr' || 'rep' => kRepStarters,
      'manager' => kManagerStarters,
      _ => kExecutiveStarters,
    };
