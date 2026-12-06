export const householdTimezones = ["UTC", ...Intl.supportedValuesOf("timeZone")];

export const administratorPasswordLength = { min: 15, max: 256 };

export function validAdministratorPasswordLength(password: string) {
  const { min, max } = administratorPasswordLength;
  return password.length >= min && password.length <= max;
}
