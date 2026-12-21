import PaymentsCommand from "../commands/definitions.ts"

/**
 * Fallback registry used by the standalone `raiton-payments` binary in packaged
 * builds where the command directory cannot be scanned.
 */
export const PaymentsCommandsRegistry = [PaymentsCommand]
export default PaymentsCommandsRegistry
