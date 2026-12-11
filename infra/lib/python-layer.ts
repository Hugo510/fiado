import { spawnSync } from "node:child_process";
import { DockerImage, type ILocalBundling } from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import type { Construct } from "constructs";

export const PYTHON_RUNTIME = lambda.Runtime.PYTHON_3_13;
export const PYTHON_ARCHITECTURE = lambda.Architecture.ARM_64;
const PYTHON_VERSION = "3.13";
/** Etiqueta de wheels para Linux ARM64, la plataforma de las Lambdas. */
const PIP_PLATFORM = "manylinux2014_aarch64";

/**
 * Argumentos de pip para instalar wheels de Linux ARM64 desde cualquier sistema.
 * `--only-binary=:all:` hace que pip falle en vez de compilar si una dependencia
 * no publica un wheel compatible.
 */
function pipArgs(outputDir: string): string[] {
  return [
    "-m", "pip", "install",
    "--requirement", "requirements.txt",
    "--target", `${outputDir}/python`,
    "--platform", PIP_PLATFORM,
    "--implementation", "cp",
    "--python-version", PYTHON_VERSION,
    "--only-binary=:all:",
    "--upgrade",
    "--no-cache-dir",
    "--disable-pip-version-check",
    "--quiet",
  ];
}

/** Ejecuta pip en el equipo que sintetiza, sin Docker. */
function localPip(requirementsDir: string): ILocalBundling {
  return {
    tryBundle(outputDir: string): boolean {
      for (const python of ["python3", "python", "py"]) {
        // En Windows, `python3` puede ser el alias de la Microsoft Store: existe
        // pero no es Python y sale con error. Un intérprete solo cuenta si
        // responde a `--version`; si no, se prueba el siguiente.
        const probe = spawnSync(python, ["--version"], { stdio: "ignore" });
        if (probe.error || probe.status !== 0) continue;
        const result = spawnSync(python, pipArgs(outputDir), {
          cwd: requirementsDir,
          stdio: ["ignore", "inherit", "inherit"],
        });
        if (result.error) continue; // este intérprete no existe; se prueba el siguiente
        if (result.status === 0) return true;
        throw new Error(
          `pip no pudo instalar las dependencias de ${requirementsDir} para ${PIP_PLATFORM}. ` +
            "Revisa que todas publiquen wheels compatibles.",
        );
      }
      return false; // sin Python local: CDK recurre a Docker
    },
  };
}

/**
 * Capa con las dependencias de Python de las Lambdas.
 *
 * `requirementsDir` contiene un `requirements.txt` con versiones fijas. La capa
 * solo se reconstruye cuando ese archivo cambia; el código propio va aparte.
 */
export function pythonDependenciesLayer(
  scope: Construct,
  id: string,
  requirementsDir: string,
): lambda.LayerVersion {
  return new lambda.LayerVersion(scope, id, {
    description: "Dependencias de Python de Fiado",
    compatibleRuntimes: [PYTHON_RUNTIME],
    compatibleArchitectures: [PYTHON_ARCHITECTURE],
    code: lambda.Code.fromAsset(requirementsDir, {
      bundling: {
        local: localPip(requirementsDir),
        // Respaldo si no hay Python local. Con Python instalado no se usa.
        image: DockerImage.fromRegistry(`public.ecr.aws/sam/build-python${PYTHON_VERSION}`),
        command: ["python", ...pipArgs("/asset-output")],
      },
    }),
  });
}
