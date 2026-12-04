"""Explicit application composition; no automatic installation or activation."""
from adapters import molding_identity as identity
from adapters.model_molding import Service
from adapters.molding_resident import ResidentDriver
from adapters.molding_observation import ObservationClient


def build_service(*, ledger, model, deployment, observation_client, inference_origin, execution_enabled=False, transport=None):
    """Caller owns ledger and peer/key provisioning. Constructor does no I/O.

    Supplying a model here validates a manifest, never inventories or admits it.
    No production configuration or server startup calls this factory.
    """
    exact = identity.validate_exact(model,deployment)
    if type(observation_client) is not ObservationClient:
        raise ValueError('verified observation transport required')
    if observation_client.node != deployment['node']: raise ValueError('observation node mismatch')
    driver = ResidentDriver(endpoint=inference_origin, approved_endpoints=[inference_origin],
                            observation_source=observation_client.observe, model_id=model['model_id'],
                            expected_profile=exact, execution_enabled=execution_enabled, transport=transport)
    return Service(ledger,driver=driver)
