<p align="center">
  <img src="docs/assets/winter-banner.svg" alt="Blanket Run winter donation platform" width="100%" />
</p>

<h1 align="center">Blanket Run</h1>

<p align="center"><strong>Winter Hacks · AWS · Donation coordination</strong></p>

<p align="center">
  <a href="https://blanket-run-imwgqe.amplifyapp.com">Live website</a> ·
  <a href="backend/API_CONTRACT.md">API reference</a> ·
  <a href="backend/DATABASE_SCHEMA_PROPOSAL.md">Data design</a>
</p>

**From a donated blanket to a tracked delivery.**

Blanket Run is a winter donation coordination platform built for the [Winter Hacks](https://www.wemakedevs.org/aws/winter) event. It brings donors, volunteers, collection centres and administrators into one workflow so teams can follow donations from submission to centre receipt.

[Live website](https://blanket-run-imwgqe.amplify.app) · [GitHub repository](https://github.com/Nishant15895/Blanket-Run) · [API documentation](backend/API_CONTRACT.md)

## The problem

Winter drives collect blankets, jackets and other warm clothing. Coordinating pickups through separate messages makes it hard to know what is on the way, what arrived and what stock a centre has available.

Blanket Run gives each participant a clear view of the next step and records the handoff between teams.

## How it works

```mermaid
flowchart LR
  D([Donor submits]) --> A{Admin review}
  A -->|Approved| P[Pickup task]
  A -->|Rejected| R[Donation rejected]
  P --> V[Volunteer collects]
  V --> T[Volunteer delivers]
  T --> C{Centre checks quantity}
  C -->|Matches| I[Receipt confirmed and inventory updated]
  C -->|Differs| X[Discrepancy for review]
  classDef start fill:#d9eef2,stroke:#287381,color:#173952;
  classDef action fill:#e1f2e9,stroke:#388461,color:#183d2c;
  classDef decision fill:#fff0d6,stroke:#bd8133,color:#57380e;
  class D,P,V,T start;
  class I action;
  class A,C decision;
```

The diagram shows the intended handoff, including the two outcomes of a centre's receipt check.

1. **Donor** selects an item, quantity and collection centre, and can attach a photo.
2. **Admin** reviews the donation and approves or rejects it. Approval creates a pickup task.
3. **Volunteer** uses the Pickup Board to claim a task and record collection and delivery.
4. **Centre manager** sees incoming donations in Centre Needs, confirms the quantity received or reports a discrepancy.
5. **Inventory** is updated when receipt is confirmed. Related donation and task records are updated together.

The platform also supports shelter requests, stock allocation, activity history and notification emails. The centre receipt and email delivery steps should be demonstrated with verified results in the deployed environment.

## Spaces for each participant

| Participant | Main actions |
| --- | --- |
| Donor | Submit donations and follow their status |
| Volunteer | View available tasks, manage assignments and record deliveries |
| Collection centre | View incoming donations, confirm receipts, report discrepancies and track inventory |
| Admin | Review registrations and donations, monitor tasks and review discrepancies |

## Built on AWS

```mermaid
flowchart LR
  subgraph Web[Web experience]
    U[Donor / Volunteer / Centre / Admin] --> A[AWS Amplify]
  end
  subgraph API[Application backend]
    G[API Gateway] --> L[AWS Lambda]
  end
  subgraph Services[AWS services]
    D[(DynamoDB)]
    C[Amazon Cognito]
    S[Amazon S3]
    E[Amazon SES]
  end
  A --> G
  L --> D
  L --> C
  L --> S
  L --> E
  classDef storage fill:#e3eefb,stroke:#447ab1,color:#183952;
  class D,S storage;
```

| Service | Purpose |
| --- | --- |
| Amplify | Hosts the web application |
| API Gateway | Provides the application API endpoint |
| Lambda | Runs the backend workflow logic |
| DynamoDB | Stores users, centres, donations, inventory, shelter requests, tasks and activity logs |
| Cognito | Supports user registration and sign-in |
| S3 | Stores donation images |
| SES | Supports email notifications |

The frontend uses React, TypeScript and Vite. The backend uses Node.js and the AWS SDK. DynamoDB transactions coordinate related changes during key handoffs, including receipt and inventory updates.

## Data model

The seven DynamoDB tables support the donation journey and shelter requests. This diagram shows application relationships between records; DynamoDB does not enforce relational foreign keys.

```mermaid
erDiagram
  Users ||--o{ Donations : submits
  Users ||--o{ Tasks : volunteers_for
  Users ||--o{ ShelterRequests : requests
  Centres ||--o{ Donations : receives
  Centres ||--o{ Tasks : handles
  Centres ||--o{ Inventory : tracks
  Centres o|--o{ ShelterRequests : assigned_to
  Donations ||--o{ Tasks : generates
  Tasks ||--o{ ActivityLogs : recorded_in
  Donations ||--o{ ActivityLogs : recorded_in
```

| Data | How it supports the workflow |
| --- | --- |
| `Users` and `Centres` | Identify participants and collection locations |
| `Donations` and `Tasks` | Track the contribution and its pickup or delivery |
| `Inventory` and `ShelterRequests` | Track available stock and requests for supplies |
| `ActivityLogs` | Record events for the activity feed and record history |

See the [schema proposal](backend/DATABASE_SCHEMA_PROPOSAL.md) for keys, indexes and access patterns.

## Run the frontend locally

Use Node.js 22.12 or newer and npm.

```bash
cd frontend
npm ci
npm run dev
```

Open the local URL printed by Vite. Live data requires the project’s deployed API and AWS resources. See the [API contract](backend/API_CONTRACT.md) for integration details and [DynamoDB deployment notes](backend/DEPLOY_DYNAMODB.md) for the data infrastructure.

To build the frontend:

```bash
npm run build
```

## Project layout

| Path | Contents |
| --- | --- |
| `frontend/` | React application and participant views |
| `backend/src/` | Lambda handlers, workflow logic and data access |
| `backend/tests/` | Backend checks |
| `backend/template-dynamodb.yaml` | DynamoDB infrastructure template |
| `backend/API_CONTRACT.md` | API reference |

## What makes the workflow useful

- **Visible handoffs** show where a donation is in its journey.
- **Receipt confirmation** records what actually arrived and supports discrepancy reporting.
- **Coordinated updates** keep donation, task and inventory changes together.
- **Role focused views** give each participant a clear set of actions.

## Demo and submission

Watch the demo using the YouTube link supplied in the hackathon submission. Start with the donor journey, follow the volunteer handoff and finish with the centre view and AWS architecture. Any workflow still awaiting live verification should be identified as such in the recording.

Built by Nishanth, Akash, Rakshith and Garima for Winter Hacks. AI assistance was used during development, including Codex. Third-party dependencies retain their respective licences.
