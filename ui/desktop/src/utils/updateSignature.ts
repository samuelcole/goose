export interface CommandResult {
  code: number;
  output: string;
}

export type RunCommand = (command: string, args: string[]) => Promise<CommandResult>;

export async function verifyUpdateSignature(
  _payloadPath: string,
  _runningAppPath: string,
  _run?: RunCommand
): Promise<void> {}
